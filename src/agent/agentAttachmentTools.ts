import {
  computeAgentAttachmentSetDigest,
  type AgentAttachmentSetRecord,
  type AgentAttachmentStore,
} from './agentAttachmentRecord.js';
import {
  agentDataChunkLinePage,
  agentDataUsesFileNameKeys,
  applyAgentDataNumericCopy,
  buildAgentAttachmentDataView,
  clipAgentAttachmentInstruction,
  findMissingAgentDataRequiredColumns,
  planAnalyzerChunkPieces,
  renderAgentDataRowsCsv,
  restrictAnalyzerChunkToRowKeys,
  splitAnalyzerChunkByRows,
  verifyAgentDataChunkCoverage,
  verifyAgentDataCoverage,
  verifyAgentDataLocalCoverage,
  AGENT_ATTACHMENT_INSTRUCTION_MAX_CHARS,
  AGENT_ATTACHMENT_INSTRUCTION_TOTAL_MAX_CHARS,
  AGENT_ATTACHMENT_MAX_CHUNKS_PER_STEP,
  type AgentAttachmentDataView,
  type AgentDataChunk,
  type AgentDataCoverageResult,
  type AgentDataRow,
} from './agentAttachmentData.js';
import { createAgentModelExecutor, MAX_AGENT_MODEL_CALL_TIMINGS_PER_STEP, type AgentModelCallInput, type AgentModelCallTiming, type AgentModelExecutor, type AgentModelCallResult } from './agentModelCall.js';
import { ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS } from '../legacy/originProviderClient.js';
import { buildAgentReferenceContext } from './agentAttachmentReference.js';
import { parseBaselBiaInputs } from './agentBaselBia.js';
import { createAgentLocationPageResolver } from './agentValuePageLocations.js';
import { applyBusinessLineDepartmentCheck } from './agentBaselBusinessLines.js';
import { applyEventCategoryCheck } from './agentBaselEventCategories.js';
import type { ToolParams, ToolResult } from './toolRegistry.js';

/**
 * The two data tools of the agent file-input foundation (F2; design
 * AGENT_FILE_INPUT_DESIGN_2026-11-18 §3.2, §3.3, §3.5).
 *
 * Both tools read attachment bodies exclusively through the execution
 * context's attachment port — a store plus the owner binding of the
 * run being executed — which the run advancer binds per run. No other
 * read path exists: without the port (for example on the legacy
 * single-request execute path, which has no run binding) both tools
 * fail closed with AGENT_ATTACHMENT_UNAVAILABLE instead of reaching
 * for data they cannot prove ownership of.
 *
 * Bodies never leave through messages, summaries or logs: tool
 * messages carry counts and codes only. The one place body text
 * appears is the artifact itself — the run owner's own data, returned
 * through the run's normal artifact delivery.
 */

export type AgentAttachmentAccess = {
  store: AgentAttachmentStore;
  ownerBinding: string;
};

export type AgentAttachmentToolContext = {
  attachments?: AgentAttachmentAccess;
  modelCall?: AgentModelExecutor;
  env?: NodeJS.ProcessEnv;
  /**
   * Wait seam for the analyzer's transient-failure retry backoff
   * (design AGENT_SEGMENT2_WALL_DIAGNOSIS_2026-11-22 §6). Production
   * wiring leaves it unset and real timers are used; tests inject an
   * instant fake so the backoff schedule is asserted, not slept.
   */
  sleepMs?: (ms: number) => Promise<void>;
};

/**
 * Provider-availability failure codes that are transient by
 * construction: the failover dispatcher itself treats them as
 * "try the next route" signals (ORIGIN_FAILOVER_TRIGGER_CODES minus
 * PROVIDER_NOT_CONFIGURED, which is a configuration fact, not a
 * passing condition). A chunk call that ends in one of these codes
 * exhausted every free route for the moment — the evidenced cause is
 * a per-minute provider window (route-3 tokens/minute, route-2
 * temporary capacity) that refills with time, so the analyzer waits
 * and retries the same chunk instead of failing the whole step (and,
 * with it, the run and every completed segment before it).
 */
export const AGENT_ANALYZER_TRANSIENT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
]);

/**
 * Backoff schedule for one chunk call: first retry after 15s, second
 * after 30s (cumulative 45s). Measured from the burst that precedes
 * the failure (the previous segment's calls), the final retry lands
 * past the 60-second rolling window the free routes enforce.
 */
export const AGENT_ANALYZER_TRANSIENT_RETRY_DELAYS_MS: readonly number[] = [15_000, 30_000];

/**
 * Per-step ceiling on cumulative retry waiting. A step that would
 * wait past this fails with the original provider code instead —
 * the pre-retry behavior — so a pathological step can never hold an
 * advance open indefinitely (the advance itself runs under the
 * caller's budget and the function's own duration cap).
 */
export const AGENT_ANALYZER_TRANSIENT_RETRY_MAX_STEP_WAIT_MS = 60_000;

export const ORIGIN_AGENT_FINDINGS_RECONCILIATION_ENABLED_ENV = 'ORIGIN_AGENT_FINDINGS_RECONCILIATION_ENABLED' as const;

export type AgentFindingsReconciliationMode = 'off' | 'shadow' | 'enforce';

/** The findings-reconciliation switch (design
 * AGENT_MA_MISREADING_COUNTERMEASURE_2026-11-23 §2 layer 2), in the
 * staged-rollout house style (I-5 premise guard, answer
 * verification): only the exact strings "shadow" and "enforce"
 * select those modes; anything else — including the variable being
 * unregistered — is OFF. OFF is the pre-measure behavior exactly:
 * the planner issues no reconciler step and the analyzers carry no
 * audit sections, so plans and bundles stay byte-identical. Shadow
 * runs the reconciliation and records its vetted list and counts in
 * the bundle while the deliverable remains the unreconciled one;
 * enforce makes the vetted list the deliverable. */
export function agentFindingsReconciliationMode(env: NodeJS.ProcessEnv): AgentFindingsReconciliationMode {
  const value = env[ORIGIN_AGENT_FINDINGS_RECONCILIATION_ENABLED_ENV];
  return value === 'shadow' || value === 'enforce' ? value : 'off';
}

export const ORIGIN_AGENT_ANALYZER_CHUNK_INTERVAL_ENABLED_ENV = 'ORIGIN_AGENT_ANALYZER_CHUNK_INTERVAL_ENABLED' as const;

/** The inter-chunk interval switch (design CAPACITY_RATE_LIMIT_
 * QUANTIFICATION_2026-11-22 §2-E), in the house style: only the exact
 * string "true" enables it; anything else — including the variable
 * being unregistered — is OFF, and OFF keeps the pre-measure behavior
 * exactly (chunks back to back, no inserted wait). */
export function agentAnalyzerChunkIntervalEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[ORIGIN_AGENT_ANALYZER_CHUNK_INTERVAL_ENABLED_ENV] === 'true';
}

/**
 * Minimum spacing inserted between one step's chunk calls while the
 * interval switch is on (design §2-E): a smoothing measure that
 * lowers how often a step's burst meets the providers' per-minute
 * windows at full density. It is deliberately NOT completion
 * machinery — the rate-limit hold (§2-B) is what converts a limit
 * into a wait — and it is sized so a maximum-size step stays inside
 * the advance's duration budget: 4 sends (5–12s each) plus 3
 * intervals ≈ 65–93s against the 120s advance cap. The interval is
 * separate from the transient-retry backoff above and never counts
 * against that ceiling: the retry waits react to a failure, this one
 * precedes a send.
 */
export const AGENT_ANALYZER_CHUNK_INTERVAL_MS = 15_000;

/**
 * How deep a budget_truncated piece may keep splitting before
 * the step accepts the execution failure (adjudication
 * 2026-11-29): each split halves the piece, so depth 3 turns a
 * 42-row piece into 21, then 11 (inside the 10–15 band), then
 * 6 — past that the truncation is not a size problem the split
 * can solve, and continuing would spend the step's calls
 * without bound.
 */
export const AGENT_ANALYZER_BUDGET_SPLIT_MAX_DEPTH = 3;

const defaultSleepMs = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

export type AgentDataOutputKind = 'rows' | 'findings' | 'text';

type LoadedData = {
  set: AgentAttachmentSetRecord;
  view: AgentAttachmentDataView;
  /** The set's file texts, in set order — the same bodies the view
   * was built from. Carried for the deterministic consumers that
   * need whole files rather than chunks: the reference-context
   * builder (対策5) and the BIA parameter read (対策6). */
  files: readonly { name: string; text: string }[];
};

async function loadBoundData(
  tool: 'attachment_reader' | 'attachment_analyzer' | 'attachment_reconciler',
  params: ToolParams,
  context: AgentAttachmentToolContext | undefined,
): Promise<{ data: LoadedData } | { failure: ToolResult }> {
  const fail = (message: string): { failure: ToolResult } => ({ failure: { ok: false, tool, message } });
  const setId = typeof params.attachmentSetId === 'string' ? params.attachmentSetId : '';
  const setDigest = typeof params.setDigest === 'string' ? params.setDigest : '';
  if (!setId || !setDigest) return fail('AGENT_ATTACHMENT_PARAMS_INVALID');
  const access = context?.attachments;
  if (!access) return fail('AGENT_ATTACHMENT_UNAVAILABLE');
  let set: AgentAttachmentSetRecord | null;
  try {
    set = await access.store.getSet(setId, access.ownerBinding);
  } catch {
    return fail('AGENT_ATTACHMENT_UNAVAILABLE');
  }
  if (!set) return fail('AGENT_ATTACHMENT_UNAVAILABLE');
  // The approved params name the set's exact contents; a set whose
  // contents no longer hash to the approved digest is not the data
  // the human approved, so execution refuses it (design §1.2).
  if (computeAgentAttachmentSetDigest(set.files) !== setDigest) return fail('AGENT_ATTACHMENT_DIGEST_MISMATCH');
  const files: { name: string; text: string }[] = [];
  for (const file of set.files) {
    let text: string | null;
    try {
      text = await access.store.getFileText(setId, access.ownerBinding, file.idx);
    } catch {
      return fail('AGENT_ATTACHMENT_UNAVAILABLE');
    }
    if (text === null) return fail('AGENT_ATTACHMENT_UNAVAILABLE');
    files.push({ name: file.name, text });
  }
  return { data: { set, view: buildAgentAttachmentDataView(files), files } };
}

/**
 * attachment_reader (design §3.2): deterministic, local, no model.
 * Publishes the structural profile the rest of the plan (and the
 * human reading the plan) works from: per-file shape, the key yardstick,
 * and the first chunk as the pass-along text.
 */
export async function executeAttachmentReader(
  params: ToolParams,
  context?: AgentAttachmentToolContext,
): Promise<ToolResult> {
  const loaded = await loadBoundData('attachment_reader', params, context);
  if ('failure' in loaded) return loaded.failure;
  const { view } = loaded.data;
  const artifact = JSON.stringify({
    kind: 'attachment-profile',
    content: view.chunks[0]?.text ?? '',
    files: view.files,
    totalChunks: view.totalChunks,
    keyField: view.keyField,
    keyCount: view.expectedKeys.length,
  });
  return {
    ok: true,
    tool: 'attachment_reader',
    artifact,
    message: `Attachment data profiled locally (${view.files.length} file(s), ${view.totalChunks} chunk(s)).`,
  };
}

const OUTPUT_KINDS: readonly AgentDataOutputKind[] = ['rows', 'findings', 'text'];

/**
 * The controlled attribute vocabulary of the audit value table
 * (failure diagnosis 2026-11-24, 対策3). The deterministic
 * candidate computation groups the table by (entity, attribute),
 * and the attribute is a label each independent chunk call writes
 * on its own: with free wording, the same attribute named two ways
 * never groups, and the cross-document comparison the audit exists
 * for silently produces zero candidates — the production M&A run
 * recorded candidateCount 0 even for the one pair the analyzer HAD
 * caught as a finding. The audit contract therefore names the
 * vocabulary and requires the label be chosen from it.
 */
export const AGENT_AUDIT_ATTRIBUTE_VOCABULARY: readonly string[] = [
  '金額',
  '株数',
  '比率・持分',
  '資金源泉',
  '日付',
  '主体名',
];

/**
 * English display labels for the controlled attribute vocabulary
 * (external evaluation follow-up 2026-12-02): an English report
 * must not carry the vocabulary's CJK labels as its item names —
 * the phase-1 external review traced part of the accuracy score
 * to exactly that. The map covers the closed vocabulary only; a
 * label outside it renders as written. Values themselves are
 * never translated — they are quotations.
 */
const AGENT_AUDIT_ATTRIBUTE_ENGLISH_LABELS: Readonly<Record<string, string>> = {
  '金額': 'amount',
  '株数': 'share count',
  '比率・持分': 'ratio / shareholding',
  '資金源泉': 'source of funds',
  '日付': 'date',
  '主体名': 'entity name',
};

/**
 * The vocabulary's core figures — the numbers a disclosure
 * stands on. The deterministic severity rule for synthesized
 * cross-check findings (design: deterministic scoring, Claude
 * Code consult 2026-12-01): a core figure contradicted inside a
 * single document is critical; a core figure contradicted across
 * documents, or any attribute contradicted inside one document,
 * is high; any other value contradiction is medium. The rule is
 * stated in the report's summary so a reader can re-derive every
 * grade.
 */
const AGENT_AUDIT_CORE_ATTRIBUTES: ReadonlySet<string> = new Set(['金額', '株数', '比率・持分']);

function deterministicCandidateSeverity(attribute: string, intraDocument: boolean): string {
  const core = AGENT_AUDIT_CORE_ATTRIBUTES.has(attribute);
  if (core && intraDocument) return 'critical';
  if (core || intraDocument) return 'high';
  return 'medium';
}

/**
 * Deterministic attribute canonicalization (function inspection
 * 2026-11-25, D2). 対策3 named the vocabulary in the audit
 * contract, but the deterministic side grouped the value table by
 * the label each chunk happened to write, so the same attribute
 * named two ways — 対価 vs 金額, 持分 vs 持株比率, 資金源泉 vs
 * funding source — never grouped, and the cross-document
 * candidates the audit exists for silently stayed unraised for
 * two of the three verified M&A pairs whenever a chunk strayed
 * from the vocabulary wording. The grouping key is now the
 * canonical vocabulary label: a written label folds (NFKC, case,
 * separators) and maps through the closed alias table below; a
 * label that maps to nothing does not pair at all — the pairing
 * contract is that a finding's pair stands in the table under
 * one controlled label, and a label outside the vocabulary is
 * not one. The alias table is deliberately closed: a synonym is
 * added here, never guessed at runtime.
 */
const AGENT_AUDIT_ATTRIBUTE_ALIASES: Readonly<Record<string, string>> = {
  '対価': '金額', '对价': '金額', '購入価格': '金額', '売買代金': '金額', '代金': '金額',
  '価格': '金額', '取引金額': '金額', '対価金額': '金額', '譲渡価格': '金額',
  'consideration': '金額', 'price': '金額', 'amount': '金額',
  'purchase price': '金額', 'transaction amount': '金額',
  '数量': '株数', '個数': '株数', '株式数': '株数',
  'quantity': '株数', 'count': '株数', 'number of shares': '株数', 'share count': '株数',
  '持分': '比率・持分', '持株比率': '比率・持分', '持股比例': '比率・持分',
  '出資比率': '比率・持分', '株式割合': '比率・持分', '持ち分': '比率・持分',
  '割合': '比率・持分', '比率': '比率・持分', '持分割合': '比率・持分', '出資割合': '比率・持分',
  'stake': '比率・持分', 'shareholding': '比率・持分', 'shareholding ratio': '比率・持分',
  'equity share': '比率・持分', 'ratio': '比率・持分',
  '资金来源': '資金源泉', '資金調達': '資金源泉', '資金調達方法': '資金源泉', '調達方法': '資金源泉',
  'funding source': '資金源泉', 'source of funds': '資金源泉', 'funding': '資金源泉',
  '期日': '日付', '年月日': '日付', 'date': '日付',
  '名称': '主体名', '会社名': '主体名', '名前': '主体名', '当事者名': '主体名',
  'entity name': '主体名', 'name': '主体名',
};

function foldAgentDataAttributeLabel(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase().replace(/[\s・/]/g, '');
}

const AGENT_AUDIT_ATTRIBUTE_BY_FOLDED_LABEL: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const label of AGENT_AUDIT_ATTRIBUTE_VOCABULARY) {
    map.set(foldAgentDataAttributeLabel(label), label);
  }
  for (const [alias, canonical] of Object.entries(AGENT_AUDIT_ATTRIBUTE_ALIASES)) {
    map.set(foldAgentDataAttributeLabel(alias), canonical);
  }
  return map;
})();

/** The canonical controlled-vocabulary label of a written
 * attribute label, or undefined when the label is outside the
 * vocabulary and its aliases — such a label never pairs. */
export function canonicalAgentDataAttribute(raw: string): string | undefined {
  if (!raw) return undefined;
  return AGENT_AUDIT_ATTRIBUTE_BY_FOLDED_LABEL.get(foldAgentDataAttributeLabel(raw));
}

/**
 * The closed set of value scopes (C2, diagnosis 2026-11-26):
 * a holding's range — before or after the transaction. Only
 * these two strings are ever a scope; anything else is not one
 * (fail closed: an unknown qualifier states no scope).
 */
export const AGENT_DATA_VALUE_SCOPES: readonly string[] = ['交易前', '交易后'];

/**
 * The scope a written attribute label states, from its trailing
 * qualifier — `持股比例（交易前）` states 交易前, `持股数量
 * （变动后）` states 交易后. A label without a known qualifier
 * states no scope. The qualifier is read, never invented: a
 * label whose qualifier is outside the closed set has none.
 */
export function agentDataValueScopeFromQualifier(raw: string): string | undefined {
  const text = raw.normalize('NFKC').trim();
  const match = /[（(]([^（）()]+)[）)]\s*$/.exec(text);
  if (!match) return undefined;
  const qualifier = match[1].trim();
  if (/交易前|变动前/.test(qualifier)) return '交易前';
  if (/交易后|变动后/.test(qualifier)) return '交易后';
  return undefined;
}

/**
 * The canonical attribute of a written label together with the
 * scope its trailing qualifier states: the qualifier is stripped
 * before the vocabulary lookup, so `持股比例（交易前）` is the
 * 比率・持分 attribute in the 交易前 scope instead of a label
 * outside the vocabulary that could never pair.
 */
function canonicalAgentDataAttributeAndScope(raw: string): {
  canonicalAttribute: string | undefined;
  scope: string | undefined;
} {
  const scope = agentDataValueScopeFromQualifier(raw);
  const base = scope !== undefined
    ? raw.normalize('NFKC').trim().replace(/[（(][^（）()]+[）)]\s*$/, '').trim()
    : raw;
  return { canonicalAttribute: canonicalAgentDataAttribute(base), scope };
}

/**
 * The effective scope of one table value: the scope recorded at
 * extraction, else the scope its attribute label's qualifier
 * states, else none. A recorded scope outside the closed set is
 * not one — the qualifier is the only fallback, never a guess.
 */
export function agentDataValueEffectiveScope(entry: AgentDataValue): string | undefined {
  if (entry.scope && AGENT_DATA_VALUE_SCOPES.includes(entry.scope)) return entry.scope;
  return agentDataValueScopeFromQualifier(entry.attribute);
}

export function analyzerInstruction(
  outputKind: AgentDataOutputKind,
  goalInstruction: string,
  view: AgentAttachmentDataView,
  structuredJsonKeys?: readonly string[],
  auditMode = false,
  hasReferenceContext = false,
): string {
  const head = 'あなたはデータ処理アシスタントです。与えられたデータ断片だけを使い、JSONだけを返してください。説明文やコードフェンスは付けないでください。断片に実在する値だけを使い、無い値は作らないでください。各断片の先頭には出典（ファイル名とチャンク位置）が別枠で示されています。出典の行はデータではありません。';
  // The rows contract names its target table when the set has one
  // (Basel segment-2 fix, 案1): until now nothing told the model
  // that the schema/sample and reference files in the chunk list
  // are not extraction targets, so a literal reading of the
  // instruction made the schema's sample rows — which carry the key
  // field — a correct answer for their chunk. The provenance frame
  // already names each chunk's file; this sentence lets the model
  // use it. The deterministic side of the contract (non-primary
  // rows are discarded, never merged) is in
  // executeAttachmentAnalyzer below.
  const rowsTarget = view.primaryFileName
    ? `対象はファイル「${view.primaryFileName}」の行だけです。他のファイルは参照用ですので、その行を出力しないでください。`
    : '';
  // Required output columns (failure diagnosis 2026-11-24, 対策4):
  // when the set carries an output schema, its columns are named
  // here as mandatory per-row output — the contract half of the
  // measure whose gate half is the final-step check in
  // executeAttachmentAnalyzer. Until now nothing named the derived
  // columns the task required, so the model was never asked for
  // them in any form it could answer.
  const rowsRequiredColumns = view.requiredOutputColumns && view.requiredOutputColumns.length > 0
    ? `各行には次の列を必ず含め、空にしないでください: ${view.requiredOutputColumns.join(', ')}。`
    : '';
  // Reference context (failure diagnosis 2026-11-24, 対策5): the
  // primary-table chunks of a rows run carry the set's definition
  // tables as a reference block after the fragment (see
  // chunkModelInput). The contract names it for what it is —
  // definitions to classify BY, never rows to output — so the
  // co-location cannot be misread as more extraction targets.
  const rowsReferenceNote = hasReferenceContext
    ? '断片の後には分類の定義（参照ブロック）が付きます。参照は分類の根拠として使い、その行を出力しないでください。'
    : '';
  // Classification discipline (B-1, rerun diagnosis
  // AGENT_RERUN_20261127_DIAGNOSIS_2026-11-27 §2.2): the Basel
  // rerun's event-level errors were not knowledge gaps — the
  // definitions were in the reference block — but judgment-axis
  // misses: events classified by the department that handled
  // them or the customer who suffered, instead of by who acted
  // and with what intent. The discipline states the two axes
  // (actor inside/outside; intent) and the definition
  // boundaries the diagnosis classified, as judgment rules the
  // model maps onto whatever codes the reference defines — not
  // as the task text, and with no answer key. It rides only
  // when the output schema names classification columns, so
  // plain extraction runs keep their previous instruction.
  const rowsClassificationDiscipline = outputKind === 'rows'
    && (view.requiredOutputColumns ?? []).some((column) => /categor|line|分類/i.test(column))
    ? '分類の判定規律: 分類は行為者で決めること。事象を起こしたのが内部者（従業員・役員）か第三者（顧客・外部者）かを出典から特定し、処理した部署や被害を受けた側が内部か外部かでは決めないこと。次に心態と原因で分けること。故意的・私的利益のための内部行為は内部不正の分類にし、組織自身の義務違反（法令・規程が求める確認・監視・適合性・説明の懈怠）は、末端で犯罪者が付け込んでいても組織側の違反の分類にすること。単純な入力・処理の誤りは故意でないので実行・処理の分類にすること。定義の境界は厳密に読むこと（職場の安全は実物資産への損害が実際に生じた場合だけ資産損害の分類とし、危険の存在や罰金だけなら雇用・安全の分類にすること。適合性違反は雇用慣行ではなくコンダクトの分類である）。事業ラインは参照の対応表に部門が載っていればその対応に必ず従い、名称の似た別の部門・ラインと取り違えないこと。対応表に無い部門は活動内容から判断し、根拠のない分類を選ばないこと。'
    : '';
  const baseShape = outputKind === 'rows'
    ? `出力形式: {"rows":[{...}]}。各行はキー項目「${view.keyField}」の値を必ず含め、断片内の対象1件につき1行にしてください。${rowsTarget}${rowsRequiredColumns}${rowsReferenceNote}${rowsClassificationDiscipline}数値は入力の表記をそのまま写してください。断片内にキー項目を持つ対象が1件も無い場合は {"rows":[]} とだけ返してください。それが正しい応答です。`
    : outputKind === 'findings'
      ? structuredJsonKeys && structuredJsonKeys.length > 0
        // Structured-JSON deliverables (design
        // AGENT_ARTIFACT_FORMAT_DESIGN_2026-11-21 §3.2): the final
        // document is assembled from typed findings plus the
        // resources and remediations the chunks name, so each chunk
        // also reports those sections. The goal text (appended below)
        // carries the report's required top-level keys and their
        // field shapes; the per-item fields here are the contract
        // the assembler reads. type/severity are optional per
        // finding — the assembler defaults them — but resources and
        // remediations must name only what the chunk actually shows.
        ? '出力形式: {"findings":[{"claim":"所見","evidence":"根拠となる入力の引用","file":"ファイル名","location":"行番号や見出し","type":"所見の短い分類ラベル","severity":"critical/high/medium/low"}],"resources":[{"kind":"リソース種別","name":"名前","namespace":"名前空間"}],"remediations":[{"action":"是正手順","priority":"high/medium/low"}]}。所見・リソース・是正手順は断片の内容だけを根拠にしてください。'
        : '出力形式: {"findings":[{"claim":"所見","evidence":"根拠となる入力の引用","file":"ファイル名","location":"行番号や見出し"}]}。所見は断片の内容だけを根拠にしてください。'
      : '出力形式: {"text":"作成した文章"}。文章は断片の内容だけを使い、無い事実を書かないでください。';
  // Audit mode (misreading countermeasure design §2, layers 1 and
  // 3): the finding shape grows the explanation and the pair's
  // second citation, and the chunk also reports the layer-1 value
  // table and structure map on the SAME call — no extra model call.
  // The wording is kept short on purpose: head + shape + this
  // addition must leave room for the goal inside
  // AGENT_ATTACHMENT_INSTRUCTION_TOTAL_MAX_CHARS (with the plain
  // findings shape the goal still gets its full
  // AGENT_ATTACHMENT_INSTRUCTION_MAX_CHARS clip).
  // The three closing rules name the read-stage dropouts the
  // agent specialist measured on failed run-f0d306fe (function
  // inspection 2026-11-25): a stake held inside an entity, a
  // checkbox-selected disclosure, and an entity written as a
  // role word were present in the sources yet never reached the
  // value table, so the deterministic pairing never saw them.
  const auditShape = auditMode && outputKind === 'findings'
    ? `監査: 各所見にexplanation（なぜ矛盾か）と対の2番目の引用evidenceB・fileB・locationBも付けること。加えて比較可能な値と文書構造を {"values":[{"entity":"主体","attribute":"属性","value":"原文の値","normalizedValue":"正規化値","file":"ファイル名","location":"場所","scope":"交易前／交易后","basis":"割合の分母・対象"}],"structure":{"agreements":[{"name":"合意名","parties":[{"name":"当事者","role":"役割"}]}],"definitions":[{"short":"略称","full":"正式名","file":"ファイル名","location":"場所"}]}} の形で返すこと。値テーブルの属性は統制語彙（${AGENT_AUDIT_ATTRIBUTE_VOCABULARY.join('／')}）から選ぶこと。比率・持分の値には、その割合の分母となる対象（何の総数に対する割合か。例：標的会社の総股本、子会社への持分ならその子会社）を対象の名称で basis に必ず併記し、金額の値には何の金額か（何を買う対価か等）を basis に併記すること。値が表の列見出しやラベルで時点を示す場合（本次权益变动前／后、交易前／后、披露前、期初／期末）は、その時点を scope に「交易前」または「交易后」で記録すること。時点が示されていなければ scope は付けないこと。分母・対象が異なる値は、主体と属性が同じでも別の値として扱うこと。所見として挙げた食い違いのペアは、同じ主体・同じ属性ラベルで値テーブルにも必ず入れること。合伙份额・出資比率など主体の中での持分は、持分を持つ主体の名称をentityにして報告すること。チェックボックスで選択された開示（資金源泉の「√自有资金」など）も値として報告すること。entityは役割語（情報披露義務人など）でなく当事者の名称で書くこと。`
    : '';
  const shape = baseShape + auditShape;
  const budget = AGENT_ATTACHMENT_INSTRUCTION_TOTAL_MAX_CHARS - head.length - shape.length - '依頼: '.length;
  // The runtime clip preserves the deliverable specification the
  // same way the plan-time clip does (対策2): a plain slice here
  // would re-drop the outputs section the planner preserved
  // whenever the fixed template leaves less than the plan cap.
  const clipped = clipAgentAttachmentInstruction(
    goalInstruction,
    Math.max(0, Math.min(AGENT_ATTACHMENT_INSTRUCTION_MAX_CHARS, budget)),
  );
  return `${head}${shape}依頼: ${clipped}`;
}

/**
 * The per-chunk model input: the chunk's provenance — file name and
 * position in the set — framed as a metadata line ahead of the body.
 * The body itself is passed through unchanged. Until 2026-11-21 the
 * model received the bare body only, so it had no way to name the
 * file a finding came from or to fill the `file` key of a rows
 * output correctly; the frame gives it both, and the analyzer
 * instruction tells it the frame is metadata, not data.
 */
function chunkModelInput(view: AgentAttachmentDataView, chunk: AgentDataChunk, referenceContext = ''): string {
  const framed = `【出典: ${chunk.fileName}（チャンク ${chunk.index + 1}/${view.totalChunks}）】\n${chunk.text}`;
  // Reference co-location (対策5): only the primary table's chunks
  // gain the definition tables — they are the calls that classify.
  // Reference-file chunks keep their bare framed form (their rows
  // are discarded under the primary-table contract anyway), and a
  // set without reference tables passes '' and stays byte-identical.
  if (referenceContext && chunk.fileName === view.primaryFileName) {
    return `${framed}\n${referenceContext}`;
  }
  return framed;
}

function extractJsonObject(text: string): unknown {
  const fenced = text.replace(/```(?:json)?/gi, '');
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(fenced.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

function coerceCell(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return null;
}

type ChunkOutput = {
  rows: AgentDataRow[];
  findings: AgentDataFinding[];
  textParts: string[];
  /** Structured-JSON sections (only when the plan carries
   * `structuredJsonKeys`; see §3.2 of the artifact-format design):
   * resources and remediations the chunks name. */
  resources: AgentDataResource[];
  remediations: AgentDataRemediation[];
  /** Layer-1 audit sections (design
   * AGENT_MA_MISREADING_COUNTERMEASURE_2026-11-23 §2 C-1/C-2): the
   * comparable values and the document structure the chunks report.
   * Only populated in audit mode, and the bundle only carries them
   * in audit mode, so non-audit bundles keep their previous shape
   * byte for byte. */
  values: AgentDataValue[];
  structure: AgentDataStructure;
};
type AgentDataFinding = {
  claim: string;
  evidence: string;
  file: string;
  location: string;
  /** Why the pair of citations is inconsistent (layer 3 of the
   * misreading countermeasure design). Optional in the schema —
   * required only in audit mode, where its absence is a parse
   * failure — because outside audit mode a finding is exactly the
   * pre-extension shape. */
  explanation?: string;
  /** The second citation of the finding's pair (layer 3): the other
   * document (or the other passage) whose value disagrees with
   * `evidence`. Optional outside the reconciliation output, whose
   * pairing discipline requires both citations. */
  evidenceB?: string;
  fileB?: string;
  locationB?: string;
  /** Short classification label (e.g. "OOMKilled"); optional — the
   * document assembler defaults it. */
  type?: string;
  /** One of critical/high/medium/low; optional — invalid or absent
   * values default at assembly. */
  severity?: string;
  /** The controlled attribute label this finding's pair stands
   * under, when the deterministic side established it (candidate
   * coverage at reconciliation, 2026-12-02). The renderer derives
   * the disclosure-impact category from it. Absent for findings
   * no candidate covers — the impact is then not stated, never
   * guessed from the claim's wording. */
  attribute?: string;
  /** The program-sliced sentence contexts of the two citations
   * (carried from the value table), quoted in place of the bare
   * values when present. */
  context?: string;
  contextB?: string;
  /** Every recorded statement of the covered candidate's group,
   * present when the group holds more than the cited pair, so
   * the report shows which value is isolated and which is
   * corroborated by the other documents. */
  statements?: { value: string; file: string; location: string }[];
  /** The constituent ratios of a group-sum finding, each with
   * the program-sliced sentence it stands in when the value
   * table recorded one (DR-G26). The renderer quotes them as
   * Evidence bullets after the sum formulas, so the Evidence
   * column alone proves every constituent ratio in its own
   * words. Absent for every other finding kind. */
  evidenceDetails?: { value: string; file: string; location: string; context?: string }[];
  /** Deterministic corroboration lines computed from the value
   * table at reconciliation (the ratio sum check). Finished
   * sentences in the report's language; the renderer prints
   * them verbatim. */
  corroboration?: string[];
  /** How this finding entered the list when no model wrote it:
   * 'deterministic-candidate' marks a finding the deterministic
   * candidate pickup (gate diagnosis 2026-11-26, 案B) synthesized
   * from a layer-1 value-mismatch candidate after the pair gate;
   * 'deterministic-narrative' marks a finding the narrative
   * cross-check (stage 3 round 3, DR-G25) synthesized from the
   * documents' own sentences. The record can always tell
   * machine-assembled findings from model-written ones. Absent
   * for model-derived findings. */
  origin?: 'deterministic-candidate' | 'deterministic-narrative';
  /** The result classification (stage 3, adjudication D):
   * 'confirmed' — the inconsistency is anchored to a
   * deterministic candidate, a recomputation or a group-sum
   * check; 'needs-confirmation' — a judged finding with no
   * deterministic anchor. The third class (not comparable) is
   * not a finding at all: it is disclosed in the coverage
   * section from the bundle's comparability exclusions. */
  classification?: 'confirmed' | 'needs-confirmation';
  /** The correction candidate with its grounds (stage 3,
   * adjudication C): the value supported by the majority of
   * statements and/or by an independent recomputation from the
   * table's own figures, as a finished sentence in the report's
   * language. */
  suggestedCorrection?: string;
  /** The pair's arithmetic difference for amount findings
   * (stage 3): a finished sentence in the report's language. */
  difference?: string;
};
type AgentDataResource = { kind: string; name: string; namespace: string };
type AgentDataRemediation = { action: string; priority?: string };

/**
 * One comparable value a chunk reports (layer 1, C-1): a quantity,
 * date, ratio or classification stated for one entity's one
 * attribute, with the citation it came from. Extraction rides the
 * existing per-chunk call; the deterministic side normalizes and
 * cross-checks these, never the model.
 */
export type AgentDataValue = {
  entity: string;
  attribute: string;
  value: string;
  /** The model's own normalization, when it could write one. The
   * deterministic grouping prefers its own normalization of `value`
   * and only falls back to this — a model-written key is never the
   * primary anchor. */
  normalizedValue?: string;
  file: string;
  location: string;
  /** The value's scope when the extraction states one (C2): one
   * of AGENT_DATA_VALUE_SCOPES — a holding before or after the
   * transaction. Absent when the source states none; the
   * candidate computation then reads the attribute label's
   * qualifier, if it states one. */
  scope?: string;
  /** The value's basis when the extraction states one (M-1,
   * rerun diagnosis 2026-11-27): what the quantity is OF — for a
   * ratio, the whole whose share it is (the company whose total
   * capital, the holder whose stake); for an amount, what it
   * prices. Two values that state different bases are different
   * attributes in substance — a 100% stake IN a subsidiary and a
   * 5% share OF the target's total capital both read 比率・持分
   * for one holder, yet they can never disagree — so the group
   * key carries the stated basis and they never pair. Free text
   * as extracted (the grouping normalizes it); absent when the
   * extraction states none, and unstated values group together
   * exactly as before, so existing extractions keep their
   * detections. */
  basis?: string;
  /** The sentence containing this value, sliced deterministically
   * by the program from the file's own text at analysis time
   * (sentence-level citations, external evaluation stage 2,
   * 2026-12-02): a bare value fragment loses the sentence's
   * qualifiers — the funds-source sentence's "partly" — so the
   * report quotes the whole sentence the value stands in. Sliced,
   * never written by the model; absent when the value could not
   * be located verbatim in its file's text. */
  context?: string;
};

/** One abbreviation definition a chunk reports (layer 1, C-2). */
export type AgentDataStructureDefinition = { short: string; full: string; file: string; location: string };
export type AgentDataStructureAgreement = { name: string; parties: { name: string; role: string }[] };
/**
 * The document structure map (layer 1, C-2): which agreements exist
 * and who their parties are, and which short names the documents
 * themselves define. Merged deterministically across chunks. It is
 * reconciliation material and observability only — never a gate —
 * because its extraction is model work and can be wrong.
 */
export type AgentDataStructure = {
  agreements: AgentDataStructureAgreement[];
  definitions: AgentDataStructureDefinition[];
};

/**
 * One deterministic value-mismatch candidate (layer 1, C-1): an
 * (entity, attribute) group whose normalized values disagree. A
 * candidate is NOT a finding — nothing surfaces it as one; it is
 * the reconciliation step's input, and the pairing discipline
 * there decides which candidates become findings.
 */
export type AgentDataValueMismatch = {
  entity: string;
  attribute: string;
  /** The group's stated basis (M-1), present when every value in
   * the group stated the same one: the reconciliation reads what
   * the paired values are OF, not only that they differ. */
  basis?: string;
  values: { value: string; normalizedValue: string; file: string; location: string }[];
};

/** Candidate ceiling: a noisy extraction must not flood the
 * reconciliation input (or the bundle) without bound. */
export const AGENT_DATA_VALUE_MISMATCH_MAX = 200;
const AGENT_DATA_VALUE_MISMATCH_VALUES_MAX = 8;

const emptyAgentDataStructure = (): AgentDataStructure => ({ agreements: [], definitions: [] });

export const AGENT_FINDING_SEVERITIES: readonly string[] = ['critical', 'high', 'medium', 'low'];
const REMEDIATION_PRIORITIES: readonly string[] = ['high', 'medium', 'low'];

function validFindingSeverity(value: unknown): string | undefined {
  return typeof value === 'string' && AGENT_FINDING_SEVERITIES.includes(value) ? value : undefined;
}

export function parseAgentDataResources(raw: unknown): AgentDataResource[] {
  if (!Array.isArray(raw)) return [];
  const resources: AgentDataResource[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const resource = item as Record<string, unknown>;
    const kind = typeof resource.kind === 'string' ? resource.kind.trim().slice(0, 120) : '';
    const name = typeof resource.name === 'string' ? resource.name.trim().slice(0, 120) : '';
    const namespace = typeof resource.namespace === 'string' ? resource.namespace.trim().slice(0, 120) : '';
    if (!kind || !name || !namespace) continue;
    resources.push({ kind, name, namespace });
  }
  return resources;
}

export function parseAgentDataRemediations(raw: unknown): AgentDataRemediation[] {
  if (!Array.isArray(raw)) return [];
  const remediations: AgentDataRemediation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const remediation = item as Record<string, unknown>;
    const action = typeof remediation.action === 'string' ? remediation.action.trim().slice(0, 500) : '';
    if (!action) continue;
    const priority = typeof remediation.priority === 'string' && REMEDIATION_PRIORITIES.includes(remediation.priority)
      ? remediation.priority
      : undefined;
    remediations.push(priority ? { action, priority } : { action });
  }
  return remediations;
}

function trimmedAuditText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Tolerant parser for the layer-1 `values` section, in the same
 * style as the resources/remediations parsers: an item missing its
 * entity, attribute or value is dropped, never allowed to fail the
 * chunk — the value table is reconciliation material, and its
 * judgment happens deterministically at mismatch computation.
 */
export function parseAgentDataValues(raw: unknown): AgentDataValue[] {
  if (!Array.isArray(raw)) return [];
  const values: AgentDataValue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const entity = trimmedAuditText(record.entity, 120);
    const attribute = trimmedAuditText(record.attribute, 120);
    const value = trimmedAuditText(record.value, 200);
    if (!entity || !attribute || !value) continue;
    const normalizedValue = trimmedAuditText(record.normalizedValue, 200);
    // Scope is one of the closed set only; anything else is
    // dropped, never trusted as a grouping dimension.
    const scope = trimmedAuditText(record.scope, 20);
    // Basis (M-1) is the extraction's own statement of what the
    // value is of; it is kept as written and only the grouping
    // normalizes it — an unstated basis stays absent.
    const basis = trimmedAuditText(record.basis, 120);
    // The program-sliced sentence context survives the chain
    // like the basis does; it is data the analyzer computed, and
    // a continuation that dropped it would silently degrade the
    // final report's citations back to bare fragments.
    const context = trimmedAuditText(record.context, 600);
    values.push({
      entity,
      attribute,
      value,
      ...(normalizedValue ? { normalizedValue } : {}),
      file: trimmedAuditText(record.file, 200),
      location: normalizeAgentDataLocation(trimmedAuditText(record.location, 200)),
      ...(scope && AGENT_DATA_VALUE_SCOPES.includes(scope) ? { scope } : {}),
      ...(basis ? { basis } : {}),
      ...(context ? { context } : {}),
    });
  }
  return values;
}

/** Tolerant parser for the layer-1 `structure` section. */
export function parseAgentDataStructure(raw: unknown): AgentDataStructure {
  const structure = emptyAgentDataStructure();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return structure;
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.agreements)) {
    for (const item of record.agreements) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const agreement = item as Record<string, unknown>;
      const name = trimmedAuditText(agreement.name, 120);
      if (!name) continue;
      const parties: { name: string; role: string }[] = [];
      if (Array.isArray(agreement.parties)) {
        for (const rawParty of agreement.parties) {
          if (!rawParty || typeof rawParty !== 'object' || Array.isArray(rawParty)) continue;
          const party = rawParty as Record<string, unknown>;
          const partyName = trimmedAuditText(party.name, 120);
          if (!partyName) continue;
          parties.push({ name: partyName, role: trimmedAuditText(party.role, 80) });
        }
      }
      structure.agreements.push({ name, parties });
    }
  }
  if (Array.isArray(record.definitions)) {
    for (const item of record.definitions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const definition = item as Record<string, unknown>;
      const short = trimmedAuditText(definition.short, 120);
      const full = trimmedAuditText(definition.full, 200);
      if (!short || !full) continue;
      structure.definitions.push({
        short,
        full,
        file: trimmedAuditText(definition.file, 200),
        location: normalizeAgentDataLocation(trimmedAuditText(definition.location, 200)),
      });
    }
  }
  return structure;
}

/**
 * Deterministic value normalization (layer 1, C-1): full-width →
 * half-width (NFKC), ISO dates from `YYYY/MM/DD`-style forms, and a
 * canonical numeric form (commas and spaces removed, a trailing
 * `%` removed, a zero-only fraction dropped, leading zeros folded)
 * so the same quantity written two ways compares equal —
 * `146,660,332.00` and `146660332` are one value, `45%` and `45.0`
 * are one value. Anything that is neither a date nor a number is
 * NOT normalized (undefined): classification values （自有資金 vs
 * 一部銀行借入） compare by their NFKC text instead, which is the
 * reconciliation model's material, not a deterministic verdict.
 */
export function normalizeAgentDataValueText(raw: string): string | undefined {
  const text = raw.normalize('NFKC').trim();
  if (!text) return undefined;
  const date = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (date) {
    const month = Number(date[2]);
    const day = Number(date[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    return `${date[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const ymd = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (ymd) {
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
    return `${ymd[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const numeric = text.replace(/[,\s]/g, '').replace(/%$/, '');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(numeric)) return undefined;
  const [intPart, fracPart] = numeric.split('.');
  const intCanonical = intPart.replace(/^([+-]?)0+(?=\d)/, '$1');
  const fracCanonical = (fracPart ?? '').replace(/0+$/, '');
  return fracCanonical ? `${intCanonical}.${fracCanonical}` : intCanonical;
}

/**
 * The deterministic structure merge (layer 1, C-2), first-seen
 * like the resources merge: agreements unite by name (their
 * parties by name + role), definitions by short + full.
 */
export function mergeAgentDataStructures(
  base: AgentDataStructure,
  extra: AgentDataStructure,
): AgentDataStructure {
  const agreements: AgentDataStructureAgreement[] = base.agreements.map((agreement) => ({
    name: agreement.name,
    parties: agreement.parties.map((party) => ({ ...party })),
  }));
  for (const agreement of extra.agreements) {
    const existing = agreements.find((candidate) => candidate.name === agreement.name);
    if (!existing) {
      agreements.push({ name: agreement.name, parties: agreement.parties.map((party) => ({ ...party })) });
      continue;
    }
    for (const party of agreement.parties) {
      if (!existing.parties.some((candidate) => candidate.name === party.name && candidate.role === party.role)) {
        existing.parties.push({ ...party });
      }
    }
  }
  const definitions = base.definitions.map((definition) => ({ ...definition }));
  for (const definition of extra.definitions) {
    if (!definitions.some((candidate) => candidate.short === definition.short && candidate.full === definition.full)) {
      definitions.push({ ...definition });
    }
  }
  return { agreements, definitions };
}

/**
 * Resolves an entity name through the structure map's definitions
 * (layer 1, C-2 (a)): a name the documents define as an abbreviation
 * groups under its full form, so the same party named two ways is
 * one entity in the value table. An unresolvable name stays as it
 * is — the resolver never guesses two names together.
 */
export function resolveAgentDataEntity(entity: string, structure: AgentDataStructure): string {
  const key = entity.normalize('NFKC').trim();
  if (!key) return key;
  const definition = structure.definitions.find(
    (candidate) => candidate.short.normalize('NFKC').trim() === key,
  );
  return definition ? definition.full.normalize('NFKC').trim() : key;
}

/**
 * The closed set of unit decorations a reported value may carry
 * (D2): one trailing unit word （元・円・株…) and/or one leading
 * 約 or currency symbol. Stripping is only ever a retry — the
 * remainder must then normalize as a whole — so a sentence that
 * merely contains a number is never reduced to one.
 */
const AGENT_DATA_VALUE_UNIT_SUFFIXES: readonly string[] = [
  'USD', 'CNY', 'JPY', 'EUR', '元', '円', 'ドル', 'ユーロ', '株', '個', '件', '名', '人',
];
const AGENT_DATA_VALUE_UNIT_PREFIXES: readonly string[] = ['約', '¥', '$', '€'];

function stripAgentDataValueUnit(text: string): string {
  let out = text;
  for (const prefix of AGENT_DATA_VALUE_UNIT_PREFIXES) {
    if (out.startsWith(prefix)) {
      out = out.slice(prefix.length).trim();
      break;
    }
  }
  for (const suffix of AGENT_DATA_VALUE_UNIT_SUFFIXES) {
    if (out.length > suffix.length && out.toUpperCase().endsWith(suffix.toUpperCase())) {
      out = out.slice(0, out.length - suffix.length).trim();
      break;
    }
  }
  return out;
}

/**
 * The deterministic typed reading of one reported value (D2):
 * the whole-text normalization, retried once with a unit
 * decoration stripped — `146,660,323.00元` is the amount
 * 146660323, `45％` is the ratio 45, `2024年3月31日` is the date
 * 2024-03-31. A value that is neither a quantity nor a date has
 * no typed reading (undefined).
 */
function normalizeAgentDataTypedValue(raw: string): string | undefined {
  const direct = normalizeAgentDataValueText(raw);
  if (direct !== undefined) return direct;
  const text = raw.normalize('NFKC').trim();
  if (!text) return undefined;
  const stripped = stripAgentDataValueUnit(text);
  return stripped !== text ? normalizeAgentDataValueText(stripped) : undefined;
}

/**
 * The deterministic reading of a funding-source value (D2): the
 * composition of funding the text states, as a sorted component
 * set. Two writings of the same composition — 自有资金 and
 * 自己資金のみ, self-funded only — read equal; a composition
 * that adds bank borrowing — 自有資金及银行借款, partly bank
 * loans — reads different, so the pair is raised (or not)
 * regardless of the language or wording each document used. A
 * text stating no known component is not read this way at all
 * (undefined): a composition is claimed only from markers
 * actually present, and a raised candidate remains material for
 * the reconciliation's judgment, never a verdict by itself.
 */
const AGENT_DATA_FUNDING_COMPONENTS: readonly { component: string; markers: readonly string[] }[] = [
  { component: 'bank', markers: ['銀行', '借款', '借入', 'ローン', 'bank', 'loan', 'borrowing'] },
  { component: 'self', markers: ['自有', '自己資金', '自己资金', 'selffunded', 'ownfunds'] },
];

export function canonicalAgentDataFundingKey(raw: string): string | undefined {
  const folded = raw.normalize('NFKC').trim().toLowerCase().replace(/[\s-]/g, '');
  if (!folded) return undefined;
  const components = AGENT_DATA_FUNDING_COMPONENTS
    .filter(({ markers }) => markers.some((marker) => folded.includes(marker)))
    .map(({ component }) => component)
    .sort();
  return components.length > 0 ? `funding:${components.join('+')}` : undefined;
}

/** The comparison key of one reported value: the deterministic
 * typed reading of the raw value first (amounts, ratios and
 * dates read across writings and unit decorations), for a
 * funding-source value its stated composition, then the model's
 * own normalizedValue read the same two ways, and only then the
 * NFKC text itself (classification values whose disagreement is
 * real but not deterministically decidable). */
function effectiveAgentDataValue(entry: AgentDataValue, canonicalAttribute: string | undefined): string {
  const typed = normalizeAgentDataTypedValue(entry.value);
  if (typed !== undefined) return typed;
  if (canonicalAttribute === '資金源泉') {
    const funding = canonicalAgentDataFundingKey(entry.value);
    if (funding !== undefined) return funding;
  }
  if (entry.normalizedValue) {
    const modelTyped = normalizeAgentDataTypedValue(entry.normalizedValue);
    if (modelTyped !== undefined) return modelTyped;
    if (canonicalAttribute === '資金源泉') {
      const modelFunding = canonicalAgentDataFundingKey(entry.normalizedValue);
      if (modelFunding !== undefined) return modelFunding;
    }
  }
  return entry.value.normalize('NFKC').trim();
}

/**
 * The grouping key of one table value (C2, diagnosis 2026-11-26;
 * M-1, rerun diagnosis 2026-11-27):
 * (resolved entity, canonical attribute, scope, basis). Two values pair
 * only within one scope — a pre-transaction holding never pairs
 * with a post-transaction one. And identification through an
 * abbreviation is only a grouping when the scope is stated and
 * equal: a value whose entity resolved through a definition, with
 * no scope stated, groups only with the identical raw name, so a
 * row the model mis-attributed to a prose name cannot ride the
 * abbreviation into another holder's group (the production M&A
 * phantom: buyer2's pre-transaction 0% for 厦门联芯美, reported
 * under 物美集团, resolved onto the seller's 36.15%). Values
 * whose entities resolve to themselves are unaffected.
 * The basis part is the M-1 dimension: values that state
 * different bases (what the ratio is a share OF, what the amount
 * prices) never pair, however identical their entity, attribute
 * and scope — the production false candidate paired a 100% stake
 * in a subsidiary with a 5% share of the target's total capital
 * because both read 比率・持分 for the same holder. A value that
 * states no basis groups under the empty part, with the other
 * unstated values, exactly as every value did before M-1.
 */
function agentDataValueGroupKey(
  entry: AgentDataValue,
  structure: AgentDataStructure,
): { key: string; resolvedEntity: string; canonicalAttribute: string | undefined; basis: string } {
  const resolvedEntity = resolveAgentDataEntity(entry.entity, structure);
  const { canonicalAttribute, scope: qualifierScope } = canonicalAgentDataAttributeAndScope(entry.attribute);
  const scope = agentDataValueEffectiveScope(entry) ?? qualifierScope;
  const rawEntity = entry.entity.normalize('NFKC').trim();
  const needsScope = resolvedEntity !== rawEntity;
  const scopePart = scope ?? (needsScope ? `raw:${rawEntity}` : '');
  const basis = entry.basis ? entry.basis.normalize('NFKC').trim() : '';
  return {
    key: `${resolvedEntity}\u0001${canonicalAttribute ?? ''}\u0001${scopePart}\u0001${basis}`,
    resolvedEntity,
    canonicalAttribute,
    basis,
  };
}

/** The semantic comparability flags one recorded statement can
 * carry (stage 3, 2026-12-02): whether its surrounding sentence
 * marks it as an AGGREGATE figure (a total over a group acting
 * in concert, not one holder's own stake), and whether it is
 * the PRE- or POST-transaction side of a stated change. Read
 * from the statement's own sentence context — the same slicing
 * the report quotes — never from the bare value. */
type AgentDataSemanticFlag = 'aggregate' | 'pre' | 'post';

const AGENT_DATA_AGGREGATE_MARKERS: readonly string[] = ['一致行动人', '合计', '合計', '合算', '总计'];
const AGENT_DATA_POST_MARKERS: readonly string[] = ['变动后', '交易后', '转让后', '权益变动后'];
const AGENT_DATA_PRE_MARKERS: readonly string[] = ['变动前', '交易前', '转让前', '权益变动前'];
/** Change verbs ("reduced from X to Y"): the value standing
 * BEFORE the verb is the change's source (pre), the one after
 * it is its result (post). Position decides — the marker alone
 * says nothing about which side a value is. */
const AGENT_DATA_CHANGE_MARKERS: readonly string[] = ['减少至', '增加至', '下降至', '降至', '升至'];

function agentDataSemanticFlags(entry: AgentDataValue): ReadonlySet<AgentDataSemanticFlag> {
  const flags = new Set<AgentDataSemanticFlag>();
  const text = entry.context ?? '';
  if (!text) return flags;
  if (AGENT_DATA_AGGREGATE_MARKERS.some((marker) => text.includes(marker))) flags.add('aggregate');
  if (AGENT_DATA_POST_MARKERS.some((marker) => text.includes(marker))) flags.add('post');
  if (AGENT_DATA_PRE_MARKERS.some((marker) => text.includes(marker))) flags.add('pre');
  const valueForms = [entry.value, entry.value.replace(/,/g, '')];
  for (const marker of AGENT_DATA_CHANGE_MARKERS) {
    const markerIndex = text.indexOf(marker);
    if (markerIndex < 0) continue;
    for (const form of valueForms) {
      const valueIndex = form ? text.indexOf(form) : -1;
      if (valueIndex < 0) continue;
      flags.add(valueIndex < markerIndex ? 'pre' : 'post');
      break;
    }
  }
  return flags;
}

/** One value group of the cross-check, with the semantic flags
 * each distinct value's statements carry (union over the
 * group's entries for that value). */
type AgentDataValueGroup = {
  entity: string;
  attribute: string;
  canonicalAttribute: string;
  basis: string;
  byValue: Map<string, AgentDataValueMismatch['values'][number]>;
  flagsByValue: Map<string, ReadonlySet<AgentDataSemanticFlag>>;
};

function groupAgentDataValues(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentDataValueGroup[] {
  const groups = new Map<string, AgentDataValueGroup>();
  for (const entry of values) {
    const { key, resolvedEntity: entity, canonicalAttribute, basis } = agentDataValueGroupKey(entry, structure);
    // The pairing contract (D2): grouping is by the canonical
    // attribute, so the same attribute written two ways groups
    // together; a label outside the controlled vocabulary does
    // not pair at all. The candidate keeps the first-seen
    // written label for display, as the merges elsewhere do.
    if (!entity || !canonicalAttribute) continue;
    let group = groups.get(key);
    if (!group) {
      group = {
        entity,
        attribute: entry.attribute.normalize('NFKC').trim(),
        canonicalAttribute,
        basis,
        byValue: new Map(),
        flagsByValue: new Map(),
      };
      groups.set(key, group);
    }
    const effective = effectiveAgentDataValue(entry, canonicalAttribute);
    if (!group.byValue.has(effective)) {
      group.byValue.set(effective, {
        value: entry.value,
        normalizedValue: effective,
        file: entry.file,
        location: entry.location,
      });
    }
    const flags = agentDataSemanticFlags(entry);
    if (flags.size > 0) {
      const existing = group.flagsByValue.get(effective);
      group.flagsByValue.set(effective, existing ? new Set([...existing, ...flags]) : flags);
    }
  }
  // DR-G26 (stage 3 rerun, 2026-12-03): the sum-derived aggregate
  // scope. A table's total row is often recorded with no context
  // sentence at all — the "合計" row label does not survive
  // extraction — so the context markers above can never fire for
  // it. What does survive is the arithmetic: the total is the
  // exact sum of the member figures stated on the same page, in
  // the same scope, under the same attribute. Such a value is an
  // aggregate by construction, and it is flagged as one so the
  // guard below can set it aside against its own members. The
  // check is exact integer arithmetic over distinct entries (a
  // member figure stated twice counts twice); ratios are out of
  // scope here because their sums round (42.11% against a stated
  // 42.12%), and a coincidental sum of unrelated figures is a
  // missed finding, never a false one — the same failure mode
  // the marker-based flag already has.
  markAgentDataSumAggregates(values, structure, groups);
  return [...groups.values()];
}

/** The strict-integer reading of one effective value, or null
 * when the value is not a plain integer (a ratio, a decimal, a
 * unit-decorated figure). Share counts are integers; anything
 * else is not a summand for the aggregate check. */
function agentDataIntegerValue(effective: string): number | null {
  const text = effective.replace(/,/g, '').trim();
  if (!/^[+-]?\d+$/.test(text)) return null;
  const num = Number(text);
  return Number.isSafeInteger(num) ? num : null;
}

/** Whether `target` is the exact sum of a subset of at least two
 * of `summands`. Bounded: full subset enumeration up to 10
 * summands (2^10), sizes 2–4 beyond that — totals of more than
 * four members in one table cell group are vanishingly rare,
 * and the guard's failure mode on a miss is a missed finding. */
function agentDataValueIsSumOfSubset(target: number, summands: readonly number[]): boolean {
  if (summands.length < 2) return false;
  if (summands.length <= 10) {
    for (let mask = 0; mask < (1 << summands.length); mask += 1) {
      let count = 0;
      let sum = 0;
      for (let index = 0; index < summands.length; index += 1) {
        if ((mask >> index) & 1) { count += 1; sum += summands[index] ?? 0; }
      }
      if (count >= 2 && sum === target) return true;
    }
    return false;
  }
  for (let size = 2; size <= 4; size += 1) {
    const pick = (start: number, chosen: number, sum: number): boolean => {
      if (chosen === size) return sum === target;
      for (let index = start; index < summands.length; index += 1) {
        if (pick(index + 1, chosen + 1, sum + (summands[index] ?? 0))) return true;
      }
      return false;
    };
    if (pick(0, 0, 0)) return true;
  }
  return false;
}

function markAgentDataSumAggregates(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
  groups: Map<string, AgentDataValueGroup>,
): void {
  for (const entry of values) {
    const { key, canonicalAttribute } = agentDataValueGroupKey(entry, structure);
    if (canonicalAttribute !== '株数') continue;
    const scope = agentDataValueEffectiveScope(entry);
    if (!scope) continue;
    const group = groups.get(key);
    if (!group) continue;
    const effective = effectiveAgentDataValue(entry, canonicalAttribute);
    const target = agentDataIntegerValue(effective);
    if (target === null) continue;
    if (group.flagsByValue.get(effective)?.has('aggregate')) continue;
    // One summand per (resolved entity, value): the extractor
    // records the same holding under both 持股数量 and 株数
    // spellings, so the same figure would otherwise count twice
    // toward a sum.
    const summands: number[] = [];
    const seenSummands = new Set<string>();
    for (const sibling of values) {
      if (sibling === entry) continue;
      const siblingKey = agentDataValueGroupKey(sibling, structure);
      if (siblingKey.canonicalAttribute !== '株数') continue;
      if (agentDataValueEffectiveScope(sibling) !== scope) continue;
      if (sibling.file !== entry.file || sibling.location !== entry.location) continue;
      // Eligibility turns on the RECORDED name, not the resolved
      // one: the concert total is recorded under the discloser's
      // full name while the discloser's own member holding is
      // recorded under its short name — the two resolve to the
      // same entity, yet the holding is a genuine summand of the
      // total (the production p.11 shape; a resolved-entity
      // exclusion drops exactly that member and the sum never
      // forms). A sibling recorded under the SAME name as the
      // candidate is the same statement, never a summand; the
      // (resolved entity, value) dedup below keeps a holding
      // recorded under both name spellings from counting twice.
      if (sibling.entity === entry.entity) continue;
      const siblingEffective = effectiveAgentDataValue(sibling, siblingKey.canonicalAttribute);
      const siblingValue = agentDataIntegerValue(siblingEffective);
      if (siblingValue === null) continue;
      const summandKey = `${siblingKey.resolvedEntity}\u0001${siblingEffective}`;
      if (seenSummands.has(summandKey)) continue;
      seenSummands.add(summandKey);
      summands.push(siblingValue);
    }
    if (!agentDataValueIsSumOfSubset(target, summands)) continue;
    const existing = group.flagsByValue.get(effective);
    group.flagsByValue.set(effective, existing ? new Set([...existing, 'aggregate']) : new Set(['aggregate' as const]));
  }
}

/** The semantic comparability guard (stage 3, adjudication A):
 * a ratio group whose distinct values disagree in aggregation
 * scope or timing — one side's statements carry an aggregate /
 * pre / post marker the other side's do not — compares figures
 * that were never stated on the same basis, so the pair is not
 * an inconsistency at all (the stage-3 false positive: one
 * holder's pre-transaction 36.15% against the concert group's
 * post-transaction total of 32.12%). Returns the asymmetric
 * dimensions, or null when the group is comparable. Scoped to
 * ratio groups, per the adjudication; other attributes keep
 * the pre-stage-3 behavior exactly. DR-G26 extends the scope
 * by one dimension for share-count groups: a 株数 group is
 * incomparable on the aggregate dimension alone — a total that
 * is the exact sum of its members (DR-G26's sum-derived flag)
 * against a member figure. Timing dimensions stay ratio-only:
 * count groups are already split by recorded scope, and the
 * aggregate dimension is the only asymmetry a count pair can
 * carry that the scope split does not already resolve. */
function agentDataGroupIncomparableDimensions(group: AgentDataValueGroup): AgentDataSemanticFlag[] | null {
  const dimensionsForAttribute: readonly AgentDataSemanticFlag[] =
    group.canonicalAttribute === '比率・持分'
      ? ['aggregate', 'pre', 'post']
      : group.canonicalAttribute === '株数'
        ? ['aggregate']
        : [];
  if (dimensionsForAttribute.length === 0 || group.byValue.size < 2) return null;
  const dimensions: AgentDataSemanticFlag[] = [];
  for (const dimension of dimensionsForAttribute) {
    let some = false;
    let all = true;
    for (const effective of group.byValue.keys()) {
      const has = group.flagsByValue.get(effective)?.has(dimension) ?? false;
      some = some || has;
      all = all && has;
    }
    if (some && !all) dimensions.push(dimension);
  }
  return dimensions.length > 0 ? dimensions : null;
}

/** A ratio group the semantic guard excluded from candidacy:
 * the values were recorded, compared, and set aside as not
 * comparable — disclosed in the report's coverage section, so
 * an exclusion is auditable rather than silent. */
export type AgentDataComparabilityExclusion = {
  entity: string;
  attribute: string;
  basis?: string;
  values: { value: string; file: string; location: string }[];
  /** The asymmetric semantic dimensions, named. */
  dimensions: AgentDataSemanticFlag[];
};

export function computeAgentDataComparabilityExclusions(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentDataComparabilityExclusion[] {
  const exclusions: AgentDataComparabilityExclusion[] = [];
  for (const group of groupAgentDataValues(values, structure)) {
    const dimensions = agentDataGroupIncomparableDimensions(group);
    if (!dimensions) continue;
    exclusions.push({
      entity: group.entity,
      attribute: group.attribute,
      ...(group.basis ? { basis: group.basis } : {}),
      values: [...group.byValue.values()].map((entry) => ({
        value: entry.value, file: entry.file, location: entry.location,
      })),
      dimensions,
    });
  }
  // Scope-split ratio pairs (stage 3 relay fix, 2026-12-02): the
  // same (entity, attribute, basis) holds distinct ratio values
  // in different recorded scopes — one side 交易前, the other
  // 交易后. The grouping already keeps them apart, so no
  // candidate forms, but without this pass the non-comparison is
  // silent: the pair is recorded here as excluded, with both
  // time dimensions named, so the report's coverage section can
  // disclose it like any other exclusion. Ratio groups only, per
  // the adjudication; a pair whose values agree across scopes is
  // the same figure stated twice, not an exclusion.
  const alreadyExcluded = new Set(exclusions.map(
    (exclusion) => `${exclusion.entity}\u0001${exclusion.attribute}\u0001${exclusion.basis ?? ''}`,
  ));
  const splitIdentities = new Map<string, {
    entity: string; attribute: string; basis: string;
    byScope: Map<string, Map<string, { value: string; file: string; location: string }>>;
  }>();
  for (const entry of values) {
    const { resolvedEntity: entity, canonicalAttribute, basis } = agentDataValueGroupKey(entry, structure);
    if (!entity || canonicalAttribute !== '比率・持分') continue;
    const scope = agentDataValueEffectiveScope(entry);
    if (!scope) continue;
    const identityKey = `${entity}\u0001${canonicalAttribute}\u0001${basis}`;
    let identity = splitIdentities.get(identityKey);
    if (!identity) {
      identity = { entity, attribute: entry.attribute.normalize('NFKC').trim(), basis, byScope: new Map() };
      splitIdentities.set(identityKey, identity);
    }
    let scopeValues = identity.byScope.get(scope);
    if (!scopeValues) {
      scopeValues = new Map();
      identity.byScope.set(scope, scopeValues);
    }
    const effective = effectiveAgentDataValue(entry, canonicalAttribute);
    if (!scopeValues.has(effective)) {
      scopeValues.set(effective, { value: entry.value, file: entry.file, location: entry.location });
    }
  }
  for (const identity of splitIdentities.values()) {
    if (identity.byScope.size < 2) continue;
    const distinct = new Map<string, { value: string; file: string; location: string }>();
    for (const scopeValues of identity.byScope.values()) {
      for (const [effective, entry] of scopeValues) distinct.set(effective, entry);
    }
    if (distinct.size < 2) continue;
    const dedupeKey = `${identity.entity}\u0001${identity.attribute}\u0001${identity.basis}`;
    if (alreadyExcluded.has(dedupeKey)) continue;
    exclusions.push({
      entity: identity.entity,
      attribute: identity.attribute,
      ...(identity.basis ? { basis: identity.basis } : {}),
      values: [...distinct.values()],
      dimensions: ['pre', 'post'],
    });
  }
  return exclusions;
}

/** How many comparable groups the value table forms (the
 * coverage denominator of the report's scope section). */
export function countAgentDataValueGroups(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): number {
  return groupAgentDataValues(values, structure).length;
}

/**
 * The deterministic cross-check (layer 1, C-1): group the value
 * table by (resolved entity, canonical attribute, scope, basis); a group holding two or
 * more distinct effective values is a mismatch candidate. The same
 * value cited from several places is one entry (first-seen) — a
 * candidate needs differing values, not differing citations.
 * Capped at AGENT_DATA_VALUE_MISMATCH_MAX groups. Ratio groups
 * the semantic comparability guard marks as comparing different
 * scopes or times never become candidates (stage 3).
 */
export function computeAgentDataValueMismatches(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentDataValueMismatch[] {
  const mismatches: AgentDataValueMismatch[] = [];
  for (const group of groupAgentDataValues(values, structure)) {
    if (group.byValue.size < 2) continue;
    if (agentDataGroupIncomparableDimensions(group)) continue;
    mismatches.push({
      entity: group.entity,
      attribute: group.attribute,
      ...(group.basis ? { basis: group.basis } : {}),
      values: [...group.byValue.values()].slice(0, AGENT_DATA_VALUE_MISMATCH_VALUES_MAX),
    });
    if (mismatches.length >= AGENT_DATA_VALUE_MISMATCH_MAX) break;
  }
  return mismatches;
}

/**
 * The recorded summary of one bundle's value table (failure
 * diagnosis 2026-11-24, 対策1(d)): how many entries the table
 * holds and how they group — the (entity, attribute, scope, basis)
 * group keys with their entry counts and distinct-value counts,
 * in the same grouping the candidate computation uses. The
 * production M&A run
 * recorded candidateCount 0 with no way to tell whether the table
 * itself was empty or its keys simply never aligned; this summary
 * separates the two (entryCount 0 vs groups whose every entry
 * agrees), and the advancer projects it into the final analyzer
 * step's live detail. Group keys and counts only — the values
 * themselves never enter the summary. The group list is capped
 * like the candidate list; `groupCount` keeps the true total so
 * a capped list is visible as one.
 */
export type AgentDataValueTableSummary = {
  entryCount: number;
  groupCount: number;
  groups: { entity: string; attribute: string; entries: number; distinctValues: number }[];
};

export function summarizeAgentDataValueTable(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentDataValueTableSummary {
  const groups = new Map<string, {
    entity: string;
    attribute: string;
    entries: number;
    distinct: Set<string>;
  }>();
  for (const entry of values) {
    const { key, resolvedEntity: entity, canonicalAttribute } = agentDataValueGroupKey(entry, structure);
    // The same canonical grouping the candidate computation
    // uses (D2): an entry whose label is outside the controlled
    // vocabulary belongs to no group here either, so the summary
    // can say the table held entries that could not pair.
    if (!entity || !canonicalAttribute) continue;
    let group = groups.get(key);
    if (!group) {
      group = { entity, attribute: entry.attribute.normalize('NFKC').trim(), entries: 0, distinct: new Set() };
      groups.set(key, group);
    }
    group.entries += 1;
    group.distinct.add(effectiveAgentDataValue(entry, canonicalAttribute));
  }
  const listed = [...groups.values()].slice(0, AGENT_DATA_VALUE_MISMATCH_MAX).map((group) => ({
    entity: group.entity,
    attribute: group.attribute,
    entries: group.entries,
    distinctValues: group.distinct.size,
  }));
  return { entryCount: values.length, groupCount: groups.size, groups: listed };
}

/**
 * Deterministic numeric value seeds (C1, diagnosis 2026-11-26):
 * values read from the chunk text itself — never from a model —
 * with the entity and attribute the surrounding text states. The
 * model's extraction drops numbers the PDF fragmentation splits
 * across lines (label on one line, value on the next) and values
 * it never looks for; the seeds are the deterministic complement,
 * not a replacement: they merge into the value table beside the
 * model's rows, and correct a model row's entity only when the
 * row's own subject says otherwise (C2). Every pattern below is
 * closed and crisp; anything ambiguous emits nothing (fail
 * closed). Seeds always carry a canonical attribute label and,
 * for pre/post holding tables, the scope the table states.
 */

const AGENT_DATA_SEED_AMOUNT_LABELS: Readonly<Record<string, string>> = {
  '协议转让对价': '金額',
  '价款支付方': '金額',
  '股份转让价款总额': '金額',
  '总价': '金額',
  '总价款': '金額',
  // `转让价格` is deliberately absent: it is the per-share price
  // (元/股), and seeding it as 金額 would pair a unit price with
  // the total amounts. `转让价款` stays — it is a total.
  '转让价款': '金額',
  '转让股份数量': '株数',
  '转让股份比例': '比率・持分',
};

const AGENT_DATA_SEED_FUNDING_MARKERS: readonly string[] = ['自有资金', '自筹资金', '银行借款'];

/** A fragment of a pre/post holding table's header: skipped
 * while looking for the next row subject, never a subject. */
const AGENT_DATA_SEED_TABLE_HEADER_FRAGMENTS: readonly string[] = [
  '本次权益变动', '持股数量', '持股比例', '占上市公司', '总股本比例', '信息披露义务人', '（股）', '（%）',
];

function seedEntityName(raw: string): string | undefined {
  const name = raw.normalize('NFKC').trim();
  if (name.length < 2 || name.length > 60) return undefined;
  if (/[、，。；：？！\s]/.test(name)) return undefined;
  if (/^[的及与在向为]/.test(name)) return undefined;
  // Parentheses must balance: a stray closing paren is a
  // fragment of a longer name, not a name.
  const open = (name.match(/[（(]/g) ?? []).length;
  const close = (name.match(/[）)]/g) ?? []).length;
  if (open !== close) return undefined;
  return name;
}

function seedStripLabelQualifier(line: string): string {
  return line.normalize('NFKC').trim().replace(/[（(][^（）()]*[）)]\s*$/, '').trim();
}

function seedIsLoneNumber(line: string): boolean {
  return /^[+-]?\d[\d,]*(?:\.\d+)?\s*(?:元|%)?$/.test(line.normalize('NFKC').trim());
}

function seedIsPercent(line: string): boolean {
  return /^\d[\d,]*(?:\.\d+)?\s*[%％]$/.test(line.normalize('NFKC').trim());
}

function seedIsCount(line: string): boolean {
  return /^\d[\d,]*$/.test(line.normalize('NFKC').trim());
}

function seedIsTableHeaderFragment(line: string): boolean {
  const text = line.normalize('NFKC').trim();
  if (!text) return true;
  // Fragments are compared against the NFKC text, so a fragment
  // written with full-width parens (`（股）`) must match its
  // half-width form (`(股)`).
  return AGENT_DATA_SEED_TABLE_HEADER_FRAGMENTS.some((fragment) => text.includes(fragment.normalize('NFKC')));
}

/**
 * Whether a name read off a holding line is a holder rather than
 * a fragment of one: at least 3 characters, and stripping the
 * corporate-suffix tokens must leave something behind — a bare
 * suffix sequence (`集团股份有限公司`, a wrapped line's tail) or
 * a bare adverb (`直接`, a wrapped line's head) is not a holder.
 */
function seedIsPlausibleHolder(name: string): boolean {
  if (name.length < 3) return false;
  const suffixes = ['股份有限公司', '有限公司', '合伙企业', '投资中心', '中心', '集团', '（有限合伙）', '(有限合伙)', '（普通合伙）', '(普通合伙)'];
  let rest = name;
  for (const suffix of suffixes) rest = rest.split(suffix).join('');
  return rest.trim().length > 0;
}

type AgentDataSeedContext = {
  /** The file's discloser, from its `信息披露义务人：<full>` line. */
  discloser?: string;
  /** The buyer of the table currently being read (`受让方N 名称`
   * followed by its full name). */
  currentBuyer?: string;
};

function seedChunkContext(lines: readonly string[]): AgentDataSeedContext {
  const context: AgentDataSeedContext = {};
  for (const line of lines) {
    const text = line.normalize('NFKC').trim();
    if (text.includes('信息披露义务人')) {
      const colon = Math.max(text.lastIndexOf('：'), text.lastIndexOf(':'));
      if (colon >= 0) {
        const name = seedEntityName(text.slice(colon + 1));
        if (name && !context.discloser) context.discloser = name;
      }
    }
  }
  return context;
}

/**
 * The seed context of one file, read across its chunks (stage 3
 * relay fix, 2026-12-02): the discloser line lives in the file's
 * first chunk while the tables it names sit in later chunks, so a
 * chunk-local read finds no discloser for the total rows and the
 * disclosure-form blocks. The file-level context is the fallback
 * the chunk-local read defers to — a chunk that states its own
 * discloser keeps it.
 */
export function extractAgentDataFileSeedContext(
  chunks: readonly AgentDataChunk[],
  fileName: string,
): AgentDataSeedContext {
  const lines: string[] = [];
  for (const chunk of chunks) {
    if (chunk.fileName !== fileName) continue;
    lines.push(...chunk.text.split('\n'));
  }
  return seedChunkContext(lines);
}

function seedLocation(chunk: AgentDataChunk, lineIndex: number): string {
  // F11 (base-factor audit 2026-11-29): when the chunk's file
  // is paged, the seed's location is the page the line falls
  // on — the form audit goals require (document name + page
  // number, the file riding on the value itself). Unpaged
  // files keep the chunk/line shape exactly as before.
  const page = agentDataChunkLinePage(chunk, lineIndex);
  return page !== null ? `Page ${page}` : `チャンク ${chunk.index + 1}・行 ${lineIndex + 1}`;
}

/**
 * Canonical form of a stated location (F11): any location
 * text that states a page — `Page 16`, `page 16`, `16ページ`,
 * `第16ページ` — normalizes to exactly `Page 16`, so a bundle
 * never mixes shapes for the same kind of position and the
 * rendered citation is uniformly "file, Page N". A location
 * that states no page is kept as written (it may be a
 * chunk/line position, which only its source chunk could
 * resolve).
 */
export function normalizeAgentDataLocation(location: string): string {
  const trimmed = location.trim();
  const stated = /(?:page|ページ)\s*(\d+)|(\d+)\s*ページ/i.exec(trimmed);
  const page = stated ? Number(stated[1] ?? stated[2]) : NaN;
  return Number.isSafeInteger(page) && page > 0 ? `Page ${page}` : trimmed;
}

/**
 * Deterministic value seeds for one chunk, in first-seen order.
 * Patterns (all chunk-local, all fail-closed):
 * (A) label/value table rows — a closed label set (`协议转让对价`
 * etc.) with a lone number on the same or a following line, and
 * `股份转让价款总额…人民币<amount>元` prose; the entity is the
 * table's buyer (`受让方N 名称`) or the file's discloser.
 * (B) `<holder>持有<ratio>%` / `<holder>持股<ratio>%` on one
 * line (or the verb ending the line and the ratio on the next);
 * the entity is the holder named on the line.
 * (C) funding source — a checked `√<marker>` line, or a sentence
 * stating the funding source (`资金来源…自有资金` /
 * `…向银行的借款`); the entity is the table's buyer or the
 * file's discloser. An unchecked `□` marker never seeds.
 * (D) pre/post holding tables — a `本次权益变动前/后` header
 * followed by rows of [subject, pre-count, pre-ratio, post-count,
 * post-ratio]; the entity is the row's subject, the scopes are
 * 交易前/交易后. A row whose four values do not match the shape
 * ends the table.
 */
export function extractAgentDataValueSeeds(chunk: AgentDataChunk, fileContext?: AgentDataSeedContext): AgentDataValue[] {
  const lines = chunk.text.split('\n');
  const context = seedChunkContext(lines);
  if (!context.discloser && fileContext?.discloser) context.discloser = fileContext.discloser;
  const seeds: AgentDataValue[] = [];
  const push = (seed: AgentDataValue): void => {
    // The scope is part of the identity: a pre-transaction row
    // and a post-transaction row may carry the same number.
    const key = `${seed.entity}|${seed.attribute}|${seed.value}|${seed.file}|${seed.location}|${seed.scope ?? ''}`;
    if (!seeds.some((existing) => `${existing.entity}|${existing.attribute}|${existing.value}|${existing.file}|${existing.location}|${existing.scope ?? ''}` === key)) {
      seeds.push(seed);
    }
  };
  const buyerEntity = (): string | undefined => context.currentBuyer ?? context.discloser;

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.normalize('NFKC').trim();

    // Table-buyer tracking: `受让方N 名称` names the buyer of
    // the table that follows, on the next non-empty line; an
    // agreement's `乙方（受让方）：<name>` line names it too.
    const buyerMark = /^受让方\d+\s*名称$/.exec(line);
    if (buyerMark) {
      let j = i + 1;
      while (j < lines.length && !lines[j].normalize('NFKC').trim()) j += 1;
      const name = j < lines.length ? seedEntityName(lines[j]) : undefined;
      if (name) context.currentBuyer = name;
      i += 1;
      continue;
    }
    // Parens and the colon are matched in both widths: the line
    // is NFKC-normalized, so a full-width `（受让方）：` in the
    // source reads as the half-width `(受让方):` here.
    const agreementBuyer = /^乙方[（(]受让方[）)][：:]\s*(.+)$/.exec(line);
    if (agreementBuyer) {
      const name = seedEntityName(agreementBuyer[1]);
      if (name) context.currentBuyer = name;
      i += 1;
      continue;
    }

    // (D) Pre/post holding table.
    if (line.includes('本次权益变动前')) {
      let k = i + 1;
      let hasAfter = false;
      while (k < lines.length && k <= i + 3) {
        if (lines[k].normalize('NFKC').includes('本次权益变动后')) { hasAfter = true; break; }
        k += 1;
      }
      if (hasAfter) {
        let j = k + 1;
        let advanced = false;
        while (j < lines.length) {
          const subjectLine = lines[j].normalize('NFKC').trim();
          if (seedIsTableHeaderFragment(subjectLine)) { j += 1; continue; }
          // A total row (合计/总计/小计) is the discloser group's
          // combined holding, not a holder of its own: its entity
          // is the file's discloser, so the row's values carry the
          // table's pre/post scope like every other row. Without
          // this the total row is the one row of the table whose
          // values reach the value table scopeless (stage 3 rerun:
          // the seller's 42.12% / 32.12% totals paired as a false
          // finding because no scope was recorded for them).
          const isTotalRow = /^(合计|总计|小计)$/.test(subjectLine);
          const subject = isTotalRow
            ? context.discloser
            : seedEntityName(subjectLine);
          if (!subject || (!isTotalRow && !seedIsPlausibleHolder(subject))) break;
          const quad = [j + 1, j + 2, j + 3, j + 4]
            .map((index) => (index < lines.length ? lines[index].normalize('NFKC').trim() : ''));
          if (!seedIsCount(quad[0]) || !seedIsPercent(quad[1]) || !seedIsCount(quad[2]) || !seedIsPercent(quad[3])) break;
          const location = seedLocation(chunk, j);
          push({ entity: subject, attribute: '株数', value: quad[0], file: chunk.fileName, location, scope: '交易前' });
          push({ entity: subject, attribute: '比率・持分', value: quad[1], file: chunk.fileName, location, scope: '交易前' });
          push({ entity: subject, attribute: '株数', value: quad[2], file: chunk.fileName, location, scope: '交易后' });
          push({ entity: subject, attribute: '比率・持分', value: quad[3], file: chunk.fileName, location, scope: '交易后' });
          j += 5;
          advanced = true;
        }
        if (advanced) { i = j; continue; }
      }
    }

    // (E) Disclosure-form holding blocks — a `持股数量/持股比例：`
    // label whose time lives in the block's own heading, not in a
    // table column (`信息披露义务人披露前…` / `本次权益变动后…`
    // in the fragmented summary form, stage 3 rerun p.28): the
    // heading is read back over the previous 12 lines (joined, so
    // a heading split across lines still reads), the value is the
    // lone number on the label line or the next non-empty line,
    // and the entity is the file's discloser. Both time markers
    // in range, or no discloser, emits nothing (fail closed).
    const holdingLabel = /^持股(数量|比例)\s*[：:]\s*(.*)$/.exec(line);
    if (holdingLabel) {
      const lookback = lines.slice(Math.max(0, i - 12), i)
        .map((candidate) => candidate.normalize('NFKC').trim()).join('');
      const isPre = /披露前|本次权益变动前|权益变动前|交易前|期初/.test(lookback);
      const isPost = /本次权益变动后|权益变动后|交易后|期末/.test(lookback);
      const discloser = context.discloser;
      if (discloser && isPre !== isPost) {
        const kind = holdingLabel[1] === '数量' ? 'count' : 'percent';
        const attribute = kind === 'count' ? '株数' : '比率・持分';
        const sameLineValue = holdingLabel[2].trim();
        let value: string | undefined;
        if (sameLineValue && (kind === 'count' ? seedIsCount(sameLineValue) : seedIsPercent(sameLineValue))) {
          value = sameLineValue;
        } else if (!sameLineValue) {
          for (let k = i + 1; k < lines.length && k <= i + 3; k += 1) {
            const candidate = lines[k].normalize('NFKC').trim();
            if (!candidate) continue;
            if (kind === 'count' ? seedIsCount(candidate) : seedIsPercent(candidate)) value = candidate;
            break;
          }
        }
        if (value) {
          push({
            entity: discloser,
            attribute,
            value: kind === 'percent' && !value.endsWith('%') && !value.endsWith('％') ? `${value}%` : value,
            file: chunk.fileName,
            location: seedLocation(chunk, i),
            scope: isPre ? '交易前' : '交易后',
          });
        }
      }
      i += 1;
      continue;
    }

    // (A) Label/value table rows: label on this line, lone
    // number on this or a following line (within 3 lines).
    const labelAttribute = AGENT_DATA_SEED_AMOUNT_LABELS[seedStripLabelQualifier(line)];
    if (labelAttribute) {
      const entity = buyerEntity();
      if (entity) {
        for (let k = i + 1; k < lines.length && k <= i + 3; k += 1) {
          const valueLine = lines[k].normalize('NFKC').trim();
          if (!valueLine) continue;
          if (seedIsLoneNumber(valueLine)) {
            push({ entity, attribute: labelAttribute, value: valueLine, file: chunk.fileName, location: seedLocation(chunk, k) });
          }
          break;
        }
      }
      i += 1;
      continue;
    }
    // Same-line label + value (`协议转让对价 146,660,332.00`).
    const sameLine = /^(.+?)\s+([+-]?\d[\d,]*(?:\.\d+)?)\s*(?:元|%)?$/.exec(line);
    if (sameLine) {
      const attribute = AGENT_DATA_SEED_AMOUNT_LABELS[seedStripLabelQualifier(sameLine[1])];
      const entity = buyerEntity();
      if (attribute && entity) {
        push({ entity, attribute, value: sameLine[2], file: chunk.fileName, location: seedLocation(chunk, i) });
      }
    }
    // (A, prose) `股份转让价款总额…人民币<amount>元` — the 元
    // is optional: the fragmented text ends some lines on the
    // bare number. `总额的50%…` never matches: 的 follows 总额.
    const totalPrice = /股份转让价款总额[（(]?为?人民币?([+-]?\d[\d,]*(?:\.\d+)?)\s*元?/.exec(line);
    if (totalPrice) {
      const entity = buyerEntity();
      if (entity) {
        push({ entity, attribute: '金額', value: totalPrice[1], file: chunk.fileName, location: seedLocation(chunk, i) });
      }
    }

    // (B) Holding ratios: `<holder>持有<ratio>%` on one line,
    // or the verb ending the line and the ratio on the next.
    const holding = /^(.+?)(?:持有|持股)\s*([\d,]+(?:\.\d+)?)\s*[%％]/.exec(line);
    if (holding) {
      const holder = seedEntityName(holding[1]);
      if (holder && seedIsPlausibleHolder(holder)) {
        push({ entity: holder, attribute: '比率・持分', value: `${holding[2]}%`, file: chunk.fileName, location: seedLocation(chunk, i) });
      }
    } else {
      const holdingSplit = /^(.+?)(?:持有|持股)\s*$/.exec(line);
      if (holdingSplit && i + 1 < lines.length) {
        const next = lines[i + 1].normalize('NFKC').trim();
        const ratio = /^([\d,]+(?:\.\d+)?)\s*[%％]/.exec(next);
        const holder = seedEntityName(holdingSplit[1]);
        if (ratio && holder && seedIsPlausibleHolder(holder)) {
          push({ entity: holder, attribute: '比率・持分', value: `${ratio[1]}%`, file: chunk.fileName, location: seedLocation(chunk, i + 1) });
        }
      }
    }

    // (C) Funding source.
    const checked = /^√\s*(.+)$/.exec(line);
    if (checked) {
      const marker = AGENT_DATA_SEED_FUNDING_MARKERS.find((candidate) => checked[1].trim() === candidate);
      const entity = buyerEntity();
      if (marker && entity) {
        push({ entity, attribute: '資金源泉', value: marker, file: chunk.fileName, location: seedLocation(chunk, i) });
      }
    } else if (line.includes('资金来源')) {
      const hasSelf = line.includes('自有资金');
      const hasBank = line.includes('银行') && /借款|贷款|借入/.test(line);
      const entity = context.discloser ?? context.currentBuyer;
      if (entity && (hasSelf || hasBank)) {
        push({
          entity,
          attribute: '資金源泉',
          value: hasSelf && hasBank ? '自有资金及银行借款' : hasSelf ? '自有资金' : '银行借款',
          file: chunk.fileName,
          location: seedLocation(chunk, i),
        });
      }
    }

    i += 1;
  }
  return seeds;
}

/**
 * Merges deterministic seeds into the value table (C1/C2):
 * a seed whose (file, canonical attribute, effective value)
 * matches exactly one model row of the same fact — the two
 * entities resolve to the same holder — corrects that row: the
 * row's entity becomes the seed's (the table row's own subject,
 * not a prose name) and a scope the seed states is filled in
 * when the row states none; the seed itself is then not added
 * twice. A seed matching a row of a different holder is a
 * distinct row (two holders may hold the same value), as is a
 * seed with no (or an ambiguous) match — added unless the same
 * entity, canonical attribute, effective value, file and scope
 * are already present (a number seeded from several chunks of
 * one file is one row). Returns a new array; the input is
 * untouched.
 */
export function applyAgentDataValueSeeds(
  values: readonly AgentDataValue[],
  seeds: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentDataValue[] {
  const next = [...values];
  const seedKeyOf = (entry: AgentDataValue): string | undefined => {
    const { canonicalAttribute } = canonicalAgentDataAttributeAndScope(entry.attribute);
    if (!canonicalAttribute) return undefined;
    return `${entry.entity}|${canonicalAttribute}|${effectiveAgentDataValue(entry, canonicalAttribute)}|${entry.file}|${agentDataValueEffectiveScope(entry) ?? ''}`;
  };
  for (const seed of seeds) {
    const seedCanonical = canonicalAgentDataAttribute(seed.attribute);
    if (!seedCanonical) continue;
    const seedEffective = effectiveAgentDataValue(seed, seedCanonical);
    const matches = next
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => {
        if (entry.file !== seed.file) return false;
        const { canonicalAttribute } = canonicalAgentDataAttributeAndScope(entry.attribute);
        return canonicalAttribute === seedCanonical
          && effectiveAgentDataValue(entry, canonicalAttribute) === seedEffective;
      });
    if (matches.length === 1) {
      const { entry, index } = matches[0];
      // A correction only when the seed and the row are the same
      // fact: their entities resolve to the same holder (a short
      // name against its full name, or the same name). Two
      // different holders may legitimately hold the same value —
      // both buyers fund from 自有资金 — and overwriting one
      // holder's row with the other's would erase a real row, so
      // an unrelated entity is a distinct row, not a correction.
      const sameFact = resolveAgentDataEntity(seed.entity, structure) === resolveAgentDataEntity(entry.entity, structure);
      if (sameFact) {
        const corrected = { ...entry };
        let changed = false;
        if (seed.entity !== entry.entity) {
          corrected.entity = seed.entity;
          changed = true;
        }
        const seedScope = agentDataValueEffectiveScope(seed);
        if (seedScope !== undefined && agentDataValueEffectiveScope(entry) === undefined) {
          corrected.scope = seedScope;
          changed = true;
        }
        if (changed) next[index] = corrected;
        continue;
      }
    }
    const key = seedKeyOf(seed);
    if (key === undefined) continue;
    if (!next.some((existing) => seedKeyOf(existing) === key)) next.push(seed);
  }
  return next;
}

/** Tolerant parser for a recorded candidate list (bundle
 * round-trip), mirroring computeAgentDataValueMismatches' shape. */
export function parseAgentDataValueMismatches(raw: unknown): AgentDataValueMismatch[] {
  if (!Array.isArray(raw)) return [];
  const mismatches: AgentDataValueMismatch[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const entity = trimmedAuditText(record.entity, 120);
    const attribute = trimmedAuditText(record.attribute, 120);
    if (!entity || !attribute || !Array.isArray(record.values)) continue;
    const basis = trimmedAuditText(record.basis, 120);
    const values: AgentDataValueMismatch['values'] = [];
    for (const rawValue of record.values) {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) continue;
      const entry = rawValue as Record<string, unknown>;
      const value = trimmedAuditText(entry.value, 200);
      if (!value) continue;
      values.push({
        value,
        normalizedValue: trimmedAuditText(entry.normalizedValue, 200) || value,
        file: trimmedAuditText(entry.file, 200),
        location: trimmedAuditText(entry.location, 200),
      });
    }
    if (values.length >= 2) mismatches.push({ entity, attribute, ...(basis ? { basis } : {}), values });
    if (mismatches.length >= AGENT_DATA_VALUE_MISMATCH_MAX) break;
  }
  return mismatches;
}

export function parseAgentDataComparabilityExclusions(raw: unknown): AgentDataComparabilityExclusion[] {
  if (!Array.isArray(raw)) return [];
  const exclusions: AgentDataComparabilityExclusion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const entity = trimmedAuditText(record.entity, 120);
    const attribute = trimmedAuditText(record.attribute, 120);
    if (!entity || !attribute || !Array.isArray(record.values)) continue;
    const basis = trimmedAuditText(record.basis, 120);
    const values: AgentDataComparabilityExclusion['values'] = [];
    for (const rawValue of record.values) {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) continue;
      const entry = rawValue as Record<string, unknown>;
      const value = trimmedAuditText(entry.value, 200);
      if (!value) continue;
      values.push({
        value,
        file: trimmedAuditText(entry.file, 200),
        location: trimmedAuditText(entry.location, 200),
      });
    }
    const dimensions = (Array.isArray(record.dimensions) ? record.dimensions : [])
      .filter((dimension): dimension is AgentDataSemanticFlag =>
        dimension === 'aggregate' || dimension === 'pre' || dimension === 'post');
    if (values.length >= 2 && dimensions.length > 0) {
      exclusions.push({ entity, attribute, ...(basis ? { basis } : {}), values, dimensions });
    }
    if (exclusions.length >= AGENT_DATA_VALUE_MISMATCH_MAX) break;
  }
  return exclusions;
}

/**
 * Why a chunk response failed the per-chunk format validation
 * (Basel fix D, diagnosis
 * AGENT_BASEL_DATA_OUTPUT_INVALID_DIAGNOSIS_2026-11-23 §2). The
 * validation stays all-or-nothing — one bad row invalidates the
 * chunk — but the failure now names which condition rejected the
 * response, so the single repair retry can say what to fix and the
 * step record can carry the kind (never the body) for diagnosis.
 * The final coverage verification is unchanged and remains the
 * fail-closed judge of content.
 */
export type AgentDataParseFailureReason =
  | 'json-not-extractable'
  | 'rows-not-array'
  | 'row-not-object'
  | 'row-key-missing'
  | 'findings-not-array'
  | 'finding-not-object'
  | 'finding-claim-missing'
  | 'finding-explanation-missing'
  | 'text-not-string';

/** The closed set of parse-failure reason tokens, for consumers
 * that validate a recorded reason (the step live detail). */
export const AGENT_DATA_PARSE_FAILURE_REASONS: readonly AgentDataParseFailureReason[] = [
  'json-not-extractable',
  'rows-not-array',
  'row-not-object',
  'row-key-missing',
  'findings-not-array',
  'finding-not-object',
  'finding-claim-missing',
  'finding-explanation-missing',
  'text-not-string',
];

export type AgentDataParseResult =
  | { ok: true; output: ChunkOutput }
  | { ok: false; reason: AgentDataParseFailureReason };

const AGENT_VALUE_CONTEXT_MAX_CHARS = 500;
const AGENT_VALUE_CONTEXT_WINDOW_CHARS = 200;

/**
 * Slice the sentence containing a recorded value out of its
 * file's text (sentence-level citations, external evaluation
 * stage 2, 2026-12-02). The search is restricted to the value's
 * page segment when the text carries `=== Page N ===` markers
 * and the location names that page. A value not found verbatim
 * is retried against a whitespace-compacted form (extracted
 * filings text breaks figures across lines) and then as a
 * tight subsequence (an extraction may normalize a stated
 * phrase, dropping a particle); still not found, the value
 * gets no context and the citation falls back to the bare
 * recorded value — a context is never invented. Sentence
 * boundaries are the CJK terminators, semicolons and newlines,
 * plus a period not followed by a digit (a figure's decimal
 * point is not a boundary). An over-long sentence is windowed
 * around the value with the cut marked, so the value itself is
 * always inside the quote.
 */
export function sliceAgentValueSentenceContext(
  text: string,
  value: string,
  location: string,
): string | undefined {
  if (!text || !value) return undefined;
  let segment = text;
  const pageMatch = /(\d+)/.exec(location);
  if (pageMatch) {
    const marker = new RegExp(`^===\\s*Page\\s+${pageMatch[1]}\\s*===\\s*$`, 'm');
    const markerMatch = marker.exec(text);
    if (markerMatch) {
      const start = markerMatch.index + markerMatch[0].length;
      const rest = text.slice(start);
      const nextMarker = /^===\s*Page\s+\d+\s*===\s*$/m.exec(rest);
      segment = nextMarker ? rest.slice(0, nextMarker.index) : rest;
    }
  }
  let at = segment.indexOf(value);
  let valueEnd = at + value.length;
  if (at < 0) {
    // Whitespace-compacted retry, with a position map back into
    // the original segment.
    const compactValue = value.replace(/\s+/g, '');
    if (!compactValue) return undefined;
    const positions: number[] = [];
    let compact = '';
    for (let i = 0; i < segment.length; i += 1) {
      if (!/\s/.test(segment[i] ?? '')) {
        positions.push(i);
        compact += segment[i];
      }
    }
    const compactAt = compact.indexOf(compactValue);
    if (compactAt >= 0) {
      at = positions[compactAt] ?? -1;
      const lastOriginal = positions[compactAt + compactValue.length - 1];
      if (at < 0 || lastOriginal === undefined) return undefined;
      valueEnd = lastOriginal + 1;
    }
  }
  if (at < 0) {
    // Subsequence retry: an extraction sometimes normalizes a
    // stated phrase — the table's 银行借款 for the document's
    // 银行的借款 — so the value's characters appear in order
    // with a few characters between them. The match must stay
    // tight (the whole span may exceed the value by at most 12
    // characters) so a scattered coincidence never qualifies.
    const maxSpan = value.length + 12;
    for (let start = 0; start < segment.length && at < 0; start += 1) {
      if (segment[start] !== value[0]) continue;
      let matched = 1;
      let cursor = start + 1;
      while (matched < value.length && cursor < segment.length && cursor - start < maxSpan) {
        if (segment[cursor] === value[matched]) matched += 1;
        cursor += 1;
      }
      if (matched === value.length && cursor - start <= maxSpan) {
        at = start;
        valueEnd = cursor;
      }
    }
    if (at < 0) return undefined;
  }
  const isTerminator = (index: number): boolean => {
    const ch = segment[index] ?? '';
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === ';') return true;
    if (ch === '.' || ch === '!' || ch === '?') return !/\d/.test(segment[index + 1] ?? '');
    return false;
  };
  let start = 0;
  for (let i = at - 1; i >= 0 && at - i <= AGENT_VALUE_CONTEXT_MAX_CHARS; i -= 1) {
    if (isTerminator(i) || segment[i] === '\n') {
      start = i + 1;
      break;
    }
  }
  let end = segment.length;
  for (let i = valueEnd; i < segment.length && i - valueEnd <= AGENT_VALUE_CONTEXT_MAX_CHARS; i += 1) {
    if (isTerminator(i)) {
      end = i + 1;
      break;
    }
    if (segment[i] === '\n') {
      end = i;
      break;
    }
  }
  let sentence = segment.slice(start, end).trim().replace(/\s+/g, ' ');
  if (sentence.length > AGENT_VALUE_CONTEXT_MAX_CHARS) {
    const valueAt = sentence.indexOf(value.replace(/\s+/g, ' '));
    const anchor = valueAt >= 0 ? valueAt : AGENT_VALUE_CONTEXT_WINDOW_CHARS;
    const from = Math.max(0, anchor - AGENT_VALUE_CONTEXT_WINDOW_CHARS);
    const to = Math.min(sentence.length, anchor + value.length + AGENT_VALUE_CONTEXT_WINDOW_CHARS);
    sentence = `${from > 0 ? '…' : ''}${sentence.slice(from, to)}${to < sentence.length ? '…' : ''}`;
  }
  return sentence.length > value.length ? sentence : undefined;
}

export function parseChunkOutputDetailed(
  outputKind: AgentDataOutputKind,
  text: string,
  view: AgentAttachmentDataView,
  options?: { auditMode?: boolean },
): AgentDataParseResult {
  const parsed = extractJsonObject(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'json-not-extractable' };
  }
  const record = parsed as Record<string, unknown>;
  const output: ChunkOutput = {
    rows: [],
    findings: [],
    textParts: [],
    resources: [],
    remediations: [],
    values: [],
    structure: emptyAgentDataStructure(),
  };
  if (outputKind === 'rows') {
    if (!Array.isArray(record.rows)) return { ok: false, reason: 'rows-not-array' };
    for (const raw of record.rows) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'row-not-object' };
      const row: AgentDataRow = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const cell = coerceCell(value);
        if (cell !== null) row[key] = cell;
      }
      const keyValue = row[view.keyField];
      if (typeof keyValue !== 'string' || keyValue.length === 0) return { ok: false, reason: 'row-key-missing' };
      output.rows.push(row);
    }
    return { ok: true, output };
  }
  if (outputKind === 'findings') {
    if (!Array.isArray(record.findings)) return { ok: false, reason: 'findings-not-array' };
    for (const raw of record.findings) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'finding-not-object' };
      const finding = raw as Record<string, unknown>;
      if (typeof finding.claim !== 'string' || !finding.claim.trim()) return { ok: false, reason: 'finding-claim-missing' };
      // Layer 3 (misreading countermeasure design §2): the
      // explanation is part of the schema in every mode — parsed
      // whenever present — but only audit mode makes it a validity
      // condition. The chunk-local requirement stops at claim +
      // explanation + one citation: the pair's second citation
      // cannot be required per chunk, because the other half of a
      // pair lives in another chunk by the nature of the task; the
      // pair is judged by the reconciliation step alone.
      const explanation = typeof finding.explanation === 'string'
        ? finding.explanation.trim().slice(0, 1000)
        : '';
      if (options?.auditMode === true && !explanation) {
        return { ok: false, reason: 'finding-explanation-missing' };
      }
      const evidenceB = typeof finding.evidenceB === 'string' ? finding.evidenceB.trim().slice(0, 200) : '';
      const fileB = typeof finding.fileB === 'string' ? finding.fileB.trim() : '';
      const locationB = typeof finding.locationB === 'string' ? normalizeAgentDataLocation(finding.locationB) : '';
      const type = typeof finding.type === 'string' && finding.type.trim()
        ? finding.type.trim().slice(0, 80)
        : undefined;
      const severity = validFindingSeverity(finding.severity);
      output.findings.push({
        claim: finding.claim.trim(),
        evidence: typeof finding.evidence === 'string' ? finding.evidence.trim().slice(0, 200) : '',
        file: typeof finding.file === 'string' ? finding.file.trim() : '',
        location: typeof finding.location === 'string' ? normalizeAgentDataLocation(finding.location) : '',
        ...(explanation ? { explanation } : {}),
        ...(evidenceB ? { evidenceB } : {}),
        ...(fileB ? { fileB } : {}),
        ...(locationB ? { locationB } : {}),
        ...(type ? { type } : {}),
        ...(severity ? { severity } : {}),
      });
    }
    // Optional structured sections: invalid items are dropped, never
    // allowed to fail the chunk — coverage is judged on findings.
    output.resources = parseAgentDataResources(record.resources);
    output.remediations = parseAgentDataRemediations(record.remediations);
    // Layer-1 audit sections ride the same tolerance: parsed
    // whenever present, merged only in audit mode (the analyzer
    // decides), so a stray section can never change a non-audit
    // bundle.
    output.values = parseAgentDataValues(record.values);
    output.structure = parseAgentDataStructure(record.structure);
    return { ok: true, output };
  }
  if (typeof record.text !== 'string') return { ok: false, reason: 'text-not-string' };
  output.textParts.push(record.text);
  return { ok: true, output };
}

/**
 * The repair-retry guidance for one parse-failure reason (Basel
 * fix D). The pre-fix repair instruction only said "return JSON",
 * so a response rejected for a missing key field was resubmitted in
 * the same shape and rejected again — the Basel reference chunks,
 * whose fragments hold no key-bearing target at all, could never
 * pass. Each reason now names the concrete defect; the key-missing
 * guidance also states the legitimate empty answer, which the rows
 * instruction itself now carries as well.
 */
export function parseFailureRepairGuidance(
  reason: AgentDataParseFailureReason,
  outputKind: AgentDataOutputKind,
  view: AgentAttachmentDataView,
): string {
  const base = '前回の応答は指定のJSON形式に適合しませんでした。';
  switch (reason) {
    case 'json-not-extractable':
      return `${base}応答からJSONオブジェクトを取り出せませんでした。説明文やコードフェンスを付けず、JSONオブジェクトだけを返してください。`;
    case 'rows-not-array':
      return `${base}rowsが配列になっていませんでした。{"rows":[{...}]}の形で、rowsを配列として返してください。`;
    case 'row-not-object':
      return `${base}rowsの要素がオブジェクトになっていませんでした。各行を{...}のオブジェクトとして返してください。`;
    case 'row-key-missing':
      return `${base}キー項目「${view.keyField}」の空でない文字列値を持たない行がありました。全ての行にキー項目「${view.keyField}」を含めてください。断片内にキー項目を持つ対象が1件も無い場合は {"rows":[]} が正しい応答です。`;
    case 'findings-not-array':
      return `${base}findingsが配列になっていませんでした。{"findings":[{...}]}の形で、findingsを配列として返してください。`;
    case 'finding-not-object':
      return `${base}findingsの要素がオブジェクトになっていませんでした。各所見を{...}のオブジェクトとして返してください。`;
    case 'finding-claim-missing':
      return `${base}claimが空か欠けている所見がありました。全ての所見にclaim（所見の文）を含めてください。`;
    case 'finding-explanation-missing':
      return `${base}explanation（なぜ矛盾と言えるのかの説明）が空か欠けている所見がありました。全ての所見にexplanationを含めてください。`;
    case 'text-not-string':
      return `${base}textが文字列になっていませんでした。{"text":"作成した文章"}の形で返してください。`;
    default:
      return `${base}JSONだけを返してください。`;
  }
}

/** Message-carried provider-attempt evidence (AGORA timeout
 * observability, diagnosis AGENT_AGORA_PROVIDER_TIMEOUT_DIAGNOSIS_
 * 2026-11-23 §5.3), in the same fixed-shape style as the parse
 * failure above: when a chunk's model call fails after its dispatch
 * recorded failover attempts, the step's failure message appends
 * them in one parenthetical — route | model | outcome | error code
 * | duration ms | transport count per attempt, `-` for an absent
 * field, attempts separated by `; `. The advancer reads the
 * parenthetical back into the step's live detail; the terminal code
 * stays the leading token, exactly as before. Only fields that match
 * the strict shapes below are encoded at all (the values arrive
 * pre-whitelisted from the provider layer; this is defense in depth
 * so a malformed value can never smuggle free text into the record
 * through the message), and at most six attempts are carried. */
const ANALYZER_ATTEMPT_PROVIDER_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const ANALYZER_ATTEMPT_MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@/_:.+-]{0,127}$/;
const ANALYZER_ATTEMPT_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,119}$/;
const ANALYZER_ATTEMPT_OUTCOMES: ReadonlySet<string> = new Set([
  'succeeded',
  'availability-error',
  'failed',
  'skipped',
]);
const ANALYZER_ATTEMPT_MAX_CARRIED = 6;
/** Message-carried final-failure detail (Basel failure diagnosis
 * 2026-11-26, 案C), appended after the attempts parenthetical in
 * the same fixed-shape style: `(finish: <reason>; reasoningTokens:
 * <count>)`, each field present only when the failed dispatch's
 * diagnostic carried it. The finish reason is re-validated against
 * the provider layer's closed completion vocabulary and the token
 * count against its usage bound (the values arrive pre-whitelisted
 * from the provider layer; this is defense in depth, exactly like
 * the attempts above), so a malformed value contributes nothing
 * and a failure carrying no detail keeps the message it had
 * before. The advancer reads the parenthetical back into the
 * step's live detail; behavior is unchanged — observability only. */
const ANALYZER_FAILURE_FINISH_REASONS: ReadonlySet<string> = new Set([
  'stop',
  'length',
  'tool_calls',
  'content_filter',
  'function_call',
]);
const ANALYZER_FAILURE_REASONING_TOKENS_MAX = 10_000_000;

function analyzerProviderFailureDetailParenthetical(
  result: Extract<AgentModelCallResult, { ok: false }>,
): string {
  const detail = result.providerFailureDetail;
  if (!detail || typeof detail !== 'object') return '';
  const parts: string[] = [];
  if (typeof detail.finishReason === 'string' && ANALYZER_FAILURE_FINISH_REASONS.has(detail.finishReason)) {
    parts.push(`finish: ${detail.finishReason}`);
  }
  if (typeof detail.usageReasoningTokens === 'number'
    && Number.isInteger(detail.usageReasoningTokens)
    && detail.usageReasoningTokens >= 0
    && detail.usageReasoningTokens <= ANALYZER_FAILURE_REASONING_TOKENS_MAX) {
    parts.push(`reasoningTokens: ${detail.usageReasoningTokens}`);
  }
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}
/** Distinct servings one step's execution trace carries at most
 * (coverage observability follow-on): a step's chunk calls
 * realistically touch one route per allocation bucket, so four is
 * generous headroom, and the cap keeps the trace a bounded shape
 * like the attempts above. */
const ANALYZER_EXECUTION_SERVINGS_MAX = 4;

export function analyzerProviderFailureMessage(
  result: Extract<AgentModelCallResult, { ok: false }>,
): string {
  const attempts = result.providerAttempts ?? [];
  const encoded: string[] = [];
  for (const attempt of attempts) {
    if (encoded.length >= ANALYZER_ATTEMPT_MAX_CARRIED) break;
    if (!attempt || typeof attempt !== 'object') continue;
    if (!ANALYZER_ATTEMPT_PROVIDER_ID_PATTERN.test(attempt.providerId)) continue;
    if (!ANALYZER_ATTEMPT_OUTCOMES.has(attempt.outcome)) continue;
    const modelId = attempt.modelId !== undefined && ANALYZER_ATTEMPT_MODEL_ID_PATTERN.test(attempt.modelId)
      ? attempt.modelId
      : '-';
    const errorCode = attempt.errorCode !== undefined && ANALYZER_ATTEMPT_ERROR_CODE_PATTERN.test(attempt.errorCode)
      ? attempt.errorCode
      : '-';
    const durationMs = typeof attempt.durationMs === 'number' && Number.isInteger(attempt.durationMs) && attempt.durationMs >= 0
      ? String(attempt.durationMs)
      : '-';
    const transport = typeof attempt.transportRequestCount === 'number'
      && Number.isInteger(attempt.transportRequestCount) && attempt.transportRequestCount >= 0
      ? String(attempt.transportRequestCount)
      : '-';
    encoded.push([attempt.providerId, modelId, attempt.outcome, errorCode, durationMs, transport].join('|'));
  }
  const attemptsParenthetical = encoded.length > 0 ? ` (attempts: ${encoded.join('; ')})` : '';
  return `${result.code}${attemptsParenthetical}${analyzerProviderFailureDetailParenthetical(result)}`;
}

/**
 * The transient-retry caller shared by the analyzer and the
 * reconciler (design AGENT_SEGMENT2_WALL_DIAGNOSIS_2026-11-22 §6):
 * only provider-availability codes retry, only within one step's
 * cumulative wait ceiling; every other failure — and a transient
 * failure that exhausts its retries — returns exactly the result
 * the unretried call returned, so the step fails with the
 * provider's own code as before. The step's declared quota charge
 * is unaffected: retries are inside the step, and the ledger
 * counts the step once.
 */
function createTransientRetryCaller(
  modelCall: AgentModelExecutor,
  sleepMs: (ms: number) => Promise<void>,
): (input: AgentModelCallInput) => Promise<AgentModelCallResult> {
  let transientWaitMs = 0;
  return async (input: AgentModelCallInput): Promise<AgentModelCallResult> => {
    let result = await modelCall(input);
    for (const delayMs of AGENT_ANALYZER_TRANSIENT_RETRY_DELAYS_MS) {
      if (result.ok !== false || !AGENT_ANALYZER_TRANSIENT_FAILURE_CODES.has(result.code)) break;
      if (transientWaitMs + delayMs > AGENT_ANALYZER_TRANSIENT_RETRY_MAX_STEP_WAIT_MS) break;
      await sleepMs(delayMs);
      transientWaitMs += delayMs;
      result = await modelCall(input);
    }
    return result;
  };
}

type PriorBundle = ChunkOutput & {
  /** The predecessor chain's recorded processed-chunk count (its
   * artifact coverage block). The final step of a file-name-key rows
   * run verifies its chain against this count, so a bundle whose
   * coverage block is missing or inconsistent fails that gate
   * closed instead of being trusted. */
  processedChunks?: number;
  /** The predecessor chain's recorded count of rows discarded under
   * the primary-table contract (案1), from its artifact coverage
   * block. Observability only — no gate reads it — so a bundle
   * written before the count existed simply contributes 0. */
  discardedRows?: number;
  /** The final analyzer step's deterministic value-mismatch
   * candidates (layer 1), present only on an audit bundle that
   * completed the set. The reconciliation step reads them from
   * here; analyzer continuations never do. */
  candidates?: AgentDataValueMismatch[];
  /** The ratio groups the semantic comparability guard set
   * aside as not comparable (stage 3): rides the bundle next to
   * the candidates so the report's coverage section can
   * disclose them. */
  comparabilityExclusions?: AgentDataComparabilityExclusion[];
};

function parsePriorBundle(content: string, outputKind: AgentDataOutputKind, view: AgentAttachmentDataView): PriorBundle | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const bundle = parsed as Record<string, unknown>;
  if (bundle.kind !== 'data-analysis' || bundle.outputKind !== outputKind) return null;
  const prior: PriorBundle = {
    rows: [],
    findings: [],
    textParts: [],
    resources: [],
    remediations: [],
    values: [],
    structure: emptyAgentDataStructure(),
  };
  if (outputKind === 'rows') {
    if (!Array.isArray(bundle.rows)) return null;
    for (const raw of bundle.rows) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const row: AgentDataRow = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const cell = coerceCell(value);
        if (cell !== null) row[key] = cell;
      }
      if (typeof row[view.keyField] !== 'string' || row[view.keyField].length === 0) return null;
      prior.rows.push(row);
    }
  } else if (outputKind === 'findings') {
    if (!Array.isArray(bundle.findings)) return null;
    for (const raw of bundle.findings) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const finding = raw as Record<string, unknown>;
      if (typeof finding.claim !== 'string') return null;
      const type = typeof finding.type === 'string' && finding.type.trim() ? finding.type.trim() : undefined;
      const severity = validFindingSeverity(finding.severity);
      prior.findings.push({
        claim: finding.claim,
        evidence: typeof finding.evidence === 'string' ? finding.evidence : '',
        file: typeof finding.file === 'string' ? finding.file : '',
        location: typeof finding.location === 'string' ? normalizeAgentDataLocation(finding.location) : '',
        ...(typeof finding.explanation === 'string' && finding.explanation ? { explanation: finding.explanation } : {}),
        ...(typeof finding.evidenceB === 'string' && finding.evidenceB ? { evidenceB: finding.evidenceB } : {}),
        ...(typeof finding.fileB === 'string' && finding.fileB ? { fileB: finding.fileB } : {}),
        ...(typeof finding.locationB === 'string' && finding.locationB ? { locationB: normalizeAgentDataLocation(finding.locationB) } : {}),
        ...(type ? { type } : {}),
        ...(severity ? { severity } : {}),
        // The deterministic-pickup mark (案B) survives the chain
        // like type/severity do, so a re-read bundle never loses
        // which findings were machine-assembled.
        ...(finding.origin === 'deterministic-candidate' || finding.origin === 'deterministic-narrative'
          ? { origin: finding.origin }
          : {}),
        // The report-context fields (2026-12-02) survive the
        // chain the same way: a continuation that dropped them
        // would degrade the final report's citations, impact
        // lines and corroboration without any record of the loss.
        ...(typeof finding.attribute === 'string' && finding.attribute ? { attribute: finding.attribute } : {}),
        ...(typeof finding.context === 'string' && finding.context ? { context: finding.context } : {}),
        ...(typeof finding.contextB === 'string' && finding.contextB ? { contextB: finding.contextB } : {}),
        ...(Array.isArray(finding.statements)
          ? {
            statements: finding.statements.flatMap((statement) => {
              if (!statement || typeof statement !== 'object' || Array.isArray(statement)) return [];
              const entry = statement as Record<string, unknown>;
              return typeof entry.value === 'string' && typeof entry.file === 'string'
                ? [{ value: entry.value, file: entry.file, location: typeof entry.location === 'string' ? entry.location : '' }]
                : [];
            }),
          }
          : {}),
        ...(Array.isArray(finding.corroboration)
          ? { corroboration: finding.corroboration.filter((line): line is string => typeof line === 'string' && line.length > 0) }
          : {}),
      });
    }
    // Structured sections survive the chain the same way findings do;
    // a continuation that dropped them would lose the earlier
    // chunks' resources and remediations from the final bundle.
    prior.resources = parseAgentDataResources(bundle.resources);
    prior.remediations = parseAgentDataRemediations(bundle.remediations);
    // Layer-1 audit sections survive the chain the same way; a
    // bundle written before they existed simply contributes empty
    // sections, and a non-audit bundle never carries them at all.
    prior.values = parseAgentDataValues(bundle.values);
    prior.structure = parseAgentDataStructure(bundle.structure);
    if (Array.isArray(bundle.candidates)) {
      prior.candidates = parseAgentDataValueMismatches(bundle.candidates);
    }
    if (Array.isArray(bundle.comparabilityExclusions)) {
      prior.comparabilityExclusions = parseAgentDataComparabilityExclusions(bundle.comparabilityExclusions);
    }
  } else {
    if (typeof bundle.content !== 'string') return null;
    if (bundle.content.length > 0) prior.textParts.push(bundle.content);
  }
  const coverage = bundle.coverage;
  if (coverage && typeof coverage === 'object' && !Array.isArray(coverage)) {
    const processed = (coverage as Record<string, unknown>).processedChunks;
    if (typeof processed === 'number' && Number.isInteger(processed) && processed >= 0) {
      prior.processedChunks = processed;
    }
    const discarded = (coverage as Record<string, unknown>).discardedRows;
    if (typeof discarded === 'number' && Number.isInteger(discarded) && discarded >= 0) {
      prior.discardedRows = discarded;
    }
  }
  return prior;
}

const AGENT_GOAL_CJK_PATTERN = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Whether the goal text is written in a CJK language — the
 * fallback deterministic language switch for the layer-3 rendering
 * labels (design §2 C-4), used when the goal carries no explicit
 * output-language directive (see agentGoalDirectedOutputLanguage).
 * The finding texts themselves are the model's, written in the
 * goal's language because the goal rides the analyzer instruction;
 * only the fixed labels are chosen here.
 */
export function agentGoalUsesCjk(goal: string): boolean {
  return AGENT_GOAL_CJK_PATTERN.test(goal);
}

const AGENT_GOAL_ENGLISH_DIRECTIVE_PATTERN = /\bin english\b|英語で(?:書|作|作成|記述|出力|回答|まとめ|お願い)|用英文|以英文|英文(?:撰写|写作|书写|输出|编写)/i;
const AGENT_GOAL_JAPANESE_DIRECTIVE_PATTERN = /\bin japanese\b|日本語で(?:書|作|作成|記述|出力|回答|まとめ|お願い)|用日文|以日文|日文(?:撰写|写作|书写|输出|编写)/i;

/**
 * The output language a goal explicitly directs, when it directs
 * exactly one (D5). Directive-shaped phrases — "Write in English",
 * 「英語で書いてください」, 「用英文撰写」 — name the language the
 * deliverable, fixed structure labels included, must be written
 * in. Only these closed shapes count: a bare mention of a language
 * (「英語の文書を要約して」) directs nothing, and a goal directing
 * both languages is undecided — both return undefined and the
 * caller falls back to the CJK check.
 */
export function agentGoalDirectedOutputLanguage(goal: string): 'english' | 'japanese' | undefined {
  const english = AGENT_GOAL_ENGLISH_DIRECTIVE_PATTERN.test(goal);
  const japanese = AGENT_GOAL_JAPANESE_DIRECTIVE_PATTERN.test(goal);
  if (english === japanese) return undefined;
  return english ? 'english' : 'japanese';
}

/**
 * Whether the layer-3 rendering labels are Japanese. An explicit
 * output-language directive decides first (D5): a goal can carry
 * CJK material — quoted source text, a Japanese harness preamble —
 * while explicitly directing another language's output, and the
 * CJK check alone rendered Japanese labels for exactly that goal
 * in production (an English audit whose headings came out
 * Japanese). Without a directive, the CJK check decides, unchanged.
 */
function agentGoalRendersJapaneseLabels(goal: string): boolean {
  const directed = agentGoalDirectedOutputLanguage(goal);
  if (directed !== undefined) return directed === 'japanese';
  return agentGoalUsesCjk(goal);
}

/**
 * The disclosure-impact category of each controlled attribute
 * (external evaluation stage 2, 2026-12-02): severity is stated
 * together with the kind of disclosure accuracy the finding
 * affects — the consideration, the funding, or the ownership
 * structure — so a reader sees what kind of statement is wrong,
 * not only how badly.
 */
const AGENT_AUDIT_IMPACT_LABELS: Readonly<Record<string, { en: string; ja: string }>> = {
  '金額': { en: 'consideration', ja: '対価' },
  '株数': { en: 'consideration (share count)', ja: '対価（株数）' },
  '比率・持分': { en: 'ownership structure', ja: '所有構造' },
  '資金源泉': { en: 'funding', ja: '資金調達' },
  '日付': { en: 'dates', ja: '日付' },
  '主体名': { en: 'party identity', ja: '主体の同一性' },
};

function renderFindingPair(finding: AgentDataFinding, index: number, japanese: boolean): string {
  const citation = (file: string, location: string, evidence: string): string => {
    const source = [file, location].filter(Boolean).join(', ');
    return japanese ? `  - \`${source}\`: 「${evidence}」` : `  - \`${source}\`: \`${evidence}\``;
  };
  const documents = [...new Set([finding.file, finding.fileB].filter(Boolean))];
  const lines = [
    japanese ? `## 所見 ${index}: ${finding.claim}` : `## Finding ${index}: ${finding.claim}`,
    japanese
      ? `- 対象文書: ${documents.join(', ')}`
      : `- Documents: ${documents.join(', ')}`,
  ];
  if (finding.severity) {
    lines.push(japanese ? `- 重要度: ${finding.severity}` : `- Severity: ${finding.severity}`);
  }
  const impact = finding.attribute ? AGENT_AUDIT_IMPACT_LABELS[finding.attribute] : undefined;
  if (impact) {
    lines.push(japanese ? `- 影響の種類: ${impact.ja}` : `- Impact: ${impact.en}`);
  }
  if (finding.attribute) {
    // Nature of the conflict (stage-3 cross-check): the
    // consideration and the share count ARE the transaction's
    // operative terms, so a conflict there is a conflict in
    // the terms themselves; ratios, funding sources, dates and
    // names are statements ABOUT the transaction, so a
    // conflict there is an inconsistency between disclosures.
    const coreTerms = finding.attribute === '金額' || finding.attribute === '株数';
    if (japanese) {
      lines.push(coreTerms
        ? '- 矛盾の性質: 主要な取引条件（対価・株数）そのものの矛盾です。開示の書き方の揺れではありません。'
        : '- 矛盾の性質: 開示文書の記載同士の不整合（開示の揺れ）です。単一の取引条件そのものが内部で矛盾しているのではありません。');
    } else {
      lines.push(coreTerms
        ? '- Nature: a conflict in the core transaction terms themselves (the consideration / share count), not a matter of how they are disclosed.'
        : '- Nature: an inconsistency between disclosure statements, not a conflict inside a single stated transaction term.');
    }
  }
  lines.push(
    japanese ? `- 矛盾の説明: ${finding.explanation ?? ''}` : `- Why it is inconsistent: ${finding.explanation ?? ''}`,
  );
  if (finding.evidenceB) {
    // A pair inside one document is a different defect from a
    // pair across documents — the document contradicts itself —
    // and the report says which it is (external evaluation
    // follow-up 2026-12-02).
    lines.push(
      finding.fileB && finding.fileB === finding.file
        ? (japanese
          ? `- 範囲: 同一文書内の不整合（${finding.file}）`
          : `- Scope: inconsistency within a single document (${finding.file})`)
        : (japanese
          ? `- 範囲: 文書間の不整合（${finding.file} と ${finding.fileB ?? ''}）`
          : `- Scope: inconsistency between documents (${finding.file} and ${finding.fileB ?? ''})`),
    );
  }
  lines.push(japanese ? '- 根拠:' : '- Evidence:');
  // Sentence-level citations (stage 2): when the program sliced
  // the sentence the value stands in, the sentence is the quote
  // — its qualifiers (a "partly", a condition) are part of the
  // evidence. The bare value remains the fallback.
  lines.push(citation(finding.file, finding.location, finding.context ?? finding.evidence));
  if (finding.evidenceB) {
    lines.push(citation(finding.fileB ?? '', finding.locationB ?? '', finding.contextB ?? finding.evidenceB));
  }
  if (finding.evidenceDetails && finding.evidenceDetails.length > 0) {
    // DR-G26 (Finding 6): the sum formula proves the total, not
    // the ratios — each constituent ratio is quoted here in its
    // own sentence, so the Evidence column alone proves all six.
    // A detail with no sliced sentence falls back to its bare
    // value, as the two formula bullets already do.
    for (const detail of finding.evidenceDetails) {
      lines.push(citation(detail.file, detail.location, detail.context ?? detail.value));
    }
  }
  if (finding.statements && finding.statements.length > 2) {
    // The group's full distribution: which documents state
    // which value, so an isolated misstatement reads as isolated
    // and a corroborated value reads as corroborated.
    const byValue = new Map<string, { file: string; location: string }[]>();
    for (const statement of finding.statements) {
      const list = byValue.get(statement.value) ?? [];
      list.push({ file: statement.file, location: statement.location });
      byValue.set(statement.value, list);
    }
    const groups = [...byValue.entries()].sort((a, b) => b[1].length - a[1].length);
    lines.push(japanese ? '- 記載の全体:' : '- All recorded statements:');
    for (const [value, places] of groups) {
      const placesText = places
        .map((place) => `${place.file}${place.location ? ` (${place.location})` : ''}`)
        .join(', ');
      const isolated = places.length === 1 && groups.length > 1;
      lines.push(
        japanese
          ? `  - 「${value}」: ${placesText}${isolated ? '（この記載のみ）' : ''}`
          : `  - \`${value}\`: ${placesText}${isolated ? ' (only statement)' : ''}`,
      );
    }
  }
  for (const line of finding.corroboration ?? []) {
    lines.push(japanese ? `- 裏付け: ${line}` : `- Corroboration: ${line}`);
  }
  // Both correction fields carry finished sentences in the
  // report's language (they name themselves), printed verbatim.
  if (finding.difference) {
    lines.push(`- ${finding.difference}`);
  }
  if (finding.suggestedCorrection) {
    lines.push(`- ${finding.suggestedCorrection}`);
  }
  if (finding.classification) {
    lines.push(
      finding.classification === 'confirmed'
        ? (japanese
          ? '- 結果の分類: 確定した矛盾（決定的な照合・検算で裏付け済み）'
          : '- Result class: confirmed inconsistency (anchored to the deterministic cross-check)')
        : (japanese
          ? '- 結果の分類: 要確認（決定的な裏付けのない所見）'
          : '- Result class: requires confirmation (no deterministic anchor)'),
    );
  }
  return lines.join('\n');
}

const FINDING_SEVERITY_RANK: Readonly<Record<string, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/**
 * The audit report's frame (external evaluation follow-up
 * 2026-12-02, and the deterministic-rendering direction of the
 * Claude Code consult 2026-12-01): a title and summary up front —
 * finding count, the severity distribution, the documents cited
 * and the ordering rule — and a coverage-and-limitations section
 * at the end, so the report states what it does not cover
 * instead of leaving silence to read as completeness.
 */
function renderFindingsHeader(findings: readonly AgentDataFinding[], japanese: boolean, ranked: boolean): string {
  const severityCounts = new Map<string, number>();
  for (const finding of findings) {
    if (finding.severity) {
      severityCounts.set(finding.severity, (severityCounts.get(finding.severity) ?? 0) + 1);
    }
  }
  const documents = [...new Set(findings.flatMap((finding) => [finding.file, finding.fileB]).filter(Boolean))];
  // The summary's main types: findings counted by the kind of
  // disclosure accuracy they affect (stage 2), in the fixed
  // category order of the impact table.
  const impactCounts = new Map<string, number>();
  for (const finding of findings) {
    if (finding.attribute && AGENT_AUDIT_IMPACT_LABELS[finding.attribute]) {
      impactCounts.set(finding.attribute, (impactCounts.get(finding.attribute) ?? 0) + 1);
    }
  }
  const impactSummary = (separator: string, format: (label: string, count: number) => string): string =>
    Object.keys(AGENT_AUDIT_IMPACT_LABELS)
      .filter((attribute) => impactCounts.has(attribute))
      .map((attribute) => format(
        japanese ? AGENT_AUDIT_IMPACT_LABELS[attribute]?.ja ?? attribute : AGENT_AUDIT_IMPACT_LABELS[attribute]?.en ?? attribute,
        impactCounts.get(attribute) ?? 0,
      ))
      .join(separator);
  // Whether further investigation is needed, from the severity
  // distribution alone, under a stated rule: a critical finding
  // means the documents cannot all be correct as stated.
  const furtherInvestigation = (severityCounts.get('critical') ?? 0) > 0
    ? (japanese
      ? '必要です。同一文書内で中核の数値が矛盾しており、記載のままでは全て正しいとは言えません。'
      : 'Required — a core figure is contradicted within a single document, so the documents cannot all be correct as stated.')
    : (severityCounts.get('high') ?? 0) > 0
      ? (japanese
        ? '推奨します。中核の数値が文書間で矛盾しています。'
        : 'Recommended — core figures are contradicted across documents.')
      : (japanese
        ? 'これらの所見だけからは、追加調査の必要は示されていません。'
        : 'Not indicated by these findings alone.');
  const lines: string[] = [];
  if (japanese) {
    lines.push('# 整合性監査レポート', '', '## 要約');
    const distribution = [...severityCounts.entries()]
      .sort((a, b) => (FINDING_SEVERITY_RANK[a[0]] ?? 9) - (FINDING_SEVERITY_RANK[b[0]] ?? 9))
      .map(([severity, count]) => `${severity} ${count}件`)
      .join('、');
    lines.push(`- 所見の件数: ${findings.length}件${distribution ? `（${distribution}）` : ''}`);
    lines.push(`- 引用文書: ${documents.join(', ')}`);
    if (impactCounts.size > 0) {
      lines.push(`- 主な種類: ${impactSummary('、', (label, count) => `${label} ${count}件`)}`);
    }
    if (severityCounts.size > 0) {
      lines.push('- 並び順: 重要度順（決定的規則：金額・株数・比率など中核の数値を上位とし、同一文書内の不整合は文書間の不整合より上に置く）');
      if (ranked && findings[0]) {
        lines.push(`- 特に重要な問題: ${findings[0].claim}`);
      }
      lines.push(`- 追加調査の要否: ${furtherInvestigation}`);
    }
    const confirmedCount = findings.filter((finding) => finding.classification === 'confirmed').length;
    const needsCount = findings.filter((finding) => finding.classification === 'needs-confirmation').length;
    if (confirmedCount + needsCount > 0) {
      lines.push(`- 結果の分類: 確定した矛盾 ${confirmedCount}件、要確認 ${needsCount}件`);
    }
  } else {
    lines.push('# Consistency Audit Report', '', '## Summary');
    const distribution = [...severityCounts.entries()]
      .sort((a, b) => (FINDING_SEVERITY_RANK[a[0]] ?? 9) - (FINDING_SEVERITY_RANK[b[0]] ?? 9))
      .map(([severity, count]) => `${severity}: ${count}`)
      .join(', ');
    lines.push(`- Findings: ${findings.length}${distribution ? ` (${distribution})` : ''}`);
    lines.push(`- Documents cited: ${documents.join(', ')}`);
    if (impactCounts.size > 0) {
      lines.push(`- Main types: ${impactSummary(', ', (label, count) => `${label}: ${count}`)}`);
    }
    if (severityCounts.size > 0) {
      lines.push('- Order: by severity under a deterministic rule (core figures — amounts, share counts, ratios — rank highest; an inconsistency within a single document ranks above the same figure across documents).');
      if (ranked && findings[0]) {
        lines.push(`- Most significant: ${findings[0].claim}`);
      }
      lines.push(`- Further investigation: ${furtherInvestigation}`);
    }
    const confirmedCount = findings.filter((finding) => finding.classification === 'confirmed').length;
    const needsCount = findings.filter((finding) => finding.classification === 'needs-confirmation').length;
    if (confirmedCount + needsCount > 0) {
      lines.push(`- Result classes: confirmed inconsistencies: ${confirmedCount}; requiring confirmation: ${needsCount}`);
    }
  }
  return lines.join('\n');
}

function renderFindingsFooter(japanese: boolean): string {
  return japanese
    ? [
      '## カバレッジと限界',
      '- 対象は、文書から抽出された比較可能な値の間の不整合です。本文だけに現れる、比較可能な値を持たない不整合は対象外です。',
      '- 引用は各文書・ページに記録された値をそのまま示します。周辺の文の引用は含みません。',
    ].join('\n')
    : [
      '## Coverage and limitations',
      '- Coverage: inconsistencies between comparable values extracted from the documents. Inconsistencies that appear only in narrative text, without comparable values, are out of scope.',
      '- Citations reproduce the exact values recorded from each document and page; the surrounding sentences are not quoted.',
    ].join('\n');
}

/** The narrative topics the deterministic narrative
 * cross-check compares across the documents (stage 3 round 3,
 * DR-G25): the statement classes the round-2 re-evaluation
 * named — parties, transaction purpose, funding, payment
 * terms, rights and obligations, transaction timing. */
export type AgentNarrativeTopicKey = 'parties' | 'purpose' | 'funding' | 'payment' | 'rights' | 'timing';

/** One narrative topic's cross-check outcome. The four
 * classes are kept distinct in the report, as the evaluation
 * required: a substantiated inconsistency (also a finding,
 * unless the value cross-check already reported it), a
 * comparison that found the statements consistent, a topic
 * whose statements could not be aligned deterministically
 * (requiring further confirmation — never asserted
 * consistent, never asserted inconsistent), and a topic that
 * was not comparable at all (stated in fewer than two
 * documents, or not stated). */
export type AgentNarrativeTopicOutcome = {
  topic: AgentNarrativeTopicKey;
  outcome: 'inconsistent' | 'consistent' | 'needs-confirmation' | 'not-comparable';
  detail: string;
  detailJa: string;
  files: readonly string[];
};

/** The machine-readable comparison coverage record (DR-G25):
 * every value group the cross-check formed — its comparison
 * key, its values with their sources, and its outcome — plus
 * the narrative topics' outcomes, so a third party can
 * re-run the comparison from the record alone. */
export type AgentComparisonCoverageRecord = {
  kind: 'comparison-coverage';
  documents: readonly string[];
  valueGroups: readonly {
    entity: string;
    attribute: string;
    basis?: string;
    values: readonly { value: string; file: string; location: string }[];
    outcome: 'consistent' | 'inconsistent' | 'excluded';
    reason?: string;
  }[];
  narrativeTopics: readonly { topic: AgentNarrativeTopicKey; outcome: AgentNarrativeTopicOutcome['outcome']; detail: string }[];
};

/** The audit's coverage facts (stage 3, adjudication D): what
 * was actually read and compared, counted from the bundle
 * itself, plus the value groups set aside as not comparable.
 * When the reconciler supplies them, the report's closing
 * section states these facts instead of a generic scope
 * declaration — coverage is proven, not asserted. The
 * narrative outcomes and the machine-readable coverage record
 * (DR-G25) ride along when the reconciler ran the narrative
 * cross-check (the enforce delivery). */
export type AgentAuditReportContext = {
  documents: readonly string[];
  valuesCompared: number;
  groupsCompared: number;
  exclusions: readonly AgentDataComparabilityExclusion[];
  narrativeOutcomes?: readonly AgentNarrativeTopicOutcome[];
  comparisonRecord?: AgentComparisonCoverageRecord;
};

function renderCoverageSection(context: AgentAuditReportContext, japanese: boolean): string {
  const dimensionLabel = (dimension: AgentDataSemanticFlag): string => japanese
    ? ({ aggregate: '集計範囲（合算）', pre: '時点（取引前）', post: '時点（取引後）' } as const)[dimension]
    : ({ aggregate: 'aggregation scope (combined total)', pre: 'timing (pre-transaction)', post: 'timing (post-transaction)' } as const)[dimension];
  const lines: string[] = [];
  if (japanese) {
    lines.push('## 網羅性と範囲');
    lines.push(`- 読んだ文書: ${context.documents.join(', ')}`);
    lines.push(`- 比較した値: ${context.valuesCompared}件（${context.groupsCompared}グループに整理し、グループ内で照合）`);
    lines.push(`- 比較不能として対象外にしたグループ: ${context.exclusions.length}件（矛盾ではありません。下記）`);
    for (const exclusion of context.exclusions) {
      const values = exclusion.values.map((entry) => `${entry.value}（${entry.file} ${entry.location}）`).join(' と ');
      lines.push(`  - ${exclusion.entity}の${exclusion.attribute}: ${values} — ${exclusion.dimensions.map(dimensionLabel).join('・')}の標識が片側にだけあり、同じ条件の値同士ではないため比較不能`);
    }
    if (context.narrativeOutcomes && context.narrativeOutcomes.length > 0) {
      lines.push(...renderNarrativeCoverageLines(context.narrativeOutcomes, true));
      lines.push('- この監査の照合範囲は、(1) 文書から抽出された値（金額・株数・比率・日付・資金源泉・当事者名など、値テーブルに記録されたもの）のグループ内照合と、(2) 上記のトピックに関する文章の記載同士の照合です。文章のトピックのうち、事実を決定的に対応づけられなかったものは「追加確認が必要」として記録し、一致とも矛盾とも断定していません。リストに無いトピックの文章は照合していません。');
    } else {
      lines.push('- この監査は、文書から抽出された値（金額・株数・比率・日付・資金源泉・当事者名など、値テーブルに記録されたもの）同士の照合です。値として抽出されなかった文章だけの記載は照合していません。');
    }
  } else {
    lines.push('## Coverage and scope');
    lines.push(`- Documents examined: ${context.documents.join(', ')}`);
    lines.push(`- Values compared: ${context.valuesCompared} recorded values, organized into ${context.groupsCompared} comparable groups and cross-checked within each group.`);
    lines.push(`- Groups set aside as not comparable (not inconsistencies): ${context.exclusions.length}`);
    for (const exclusion of context.exclusions) {
      const values = exclusion.values.map((entry) => `${entry.value} (${entry.file}, ${entry.location})`).join(' vs ');
      lines.push(`  - ${exclusion.entity} — ${exclusion.attribute}: ${values} — the ${exclusion.dimensions.map(dimensionLabel).join(' / ')} marker appears on one side only, so the values were not stated on the same basis and cannot disagree.`);
    }
    if (context.narrativeOutcomes && context.narrativeOutcomes.length > 0) {
      lines.push(...renderNarrativeCoverageLines(context.narrativeOutcomes, false));
      lines.push('- Scope of this audit: (1) the values extracted from the documents (amounts, share counts, ratios, dates, funding sources and party names as recorded in the value table), cross-checked within each group; and (2) narrative statements on the topics listed above, cross-checked across the documents. A narrative topic whose facts could not be aligned deterministically is recorded as requiring further confirmation — it is not asserted consistent and not asserted inconsistent. Narrative topics outside the list were not cross-checked.');
    } else {
      lines.push('- This audit cross-checks the values extracted from the documents (amounts, share counts, ratios, dates, funding sources and party names as recorded in the value table). Narrative statements that were not extracted as comparable values were not cross-checked.');
    }
  }
  if (context.comparisonRecord) {
    lines.push('');
    lines.push(japanese ? '## 照合カバレッジ記録（機械可読）' : '## Comparison coverage record (machine-readable)');
    lines.push('```json');
    lines.push(JSON.stringify(context.comparisonRecord, null, 2));
    lines.push('```');
  }
  return lines.join('\n');
}

/** The narrative cross-check's lines in the coverage section
 * (DR-G25): the compared topics grouped by outcome class, so
 * confirmed inconsistencies, consistent topics, topics
 * requiring further confirmation and non-comparable topics
 * are visibly distinct — the separation the re-evaluation
 * required. */
function renderNarrativeCoverageLines(outcomes: readonly AgentNarrativeTopicOutcome[], japanese: boolean): string[] {
  const label = (topic: AgentNarrativeTopicKey): string => (NARRATIVE_TOPIC_LABELS[topic][japanese ? 'ja' : 'en']);
  const lines: string[] = [];
  lines.push(japanese
    ? `- 文章の記載の横断照合（値として抽出されなかった記載）: ${outcomes.length}トピックを文書間で照合しました。`
    : `- Narrative cross-check (statements not extracted as values): ${outcomes.length} topics compared across the documents.`);
  for (const outcome of outcomes) {
    if (outcome.outcome === 'inconsistent' || outcome.outcome === 'consistent') {
      lines.push(`  - ${label(outcome.topic)}: ${japanese ? outcome.detailJa : outcome.detail}`);
    }
  }
  const needsConfirmation = outcomes.filter((outcome) => outcome.outcome === 'needs-confirmation');
  if (needsConfirmation.length > 0) {
    lines.push(japanese
      ? `  - 追加確認が必要（矛盾ではありません）: ${needsConfirmation.map((outcome) => `${label(outcome.topic)}（${outcome.detailJa}）`).join('、')}`
      : `  - Requiring further confirmation (not inconsistencies): ${needsConfirmation.map((outcome) => `${label(outcome.topic)} (${outcome.detail})`).join('; ')}`);
  }
  const notComparable = outcomes.filter((outcome) => outcome.outcome === 'not-comparable');
  if (notComparable.length > 0) {
    lines.push(japanese
      ? `  - 比較対象外: ${notComparable.map((outcome) => `${label(outcome.topic)}（${outcome.detailJa}）`).join('、')}`
      : `  - Not comparable: ${notComparable.map((outcome) => `${label(outcome.topic)} (${outcome.detail})`).join('; ')}`);
  }
  return lines;
}

/**
 * Renders the findings bundle's text form. A finding carrying an
 * explanation renders in the layer-3 pair structure (design §2
 * C-4) — heading, documents, severity, why-it-is-inconsistent,
 * scope, and the pair of citations — with labels in the goal's
 * language, framed by the report header (title + summary) and
 * the coverage-and-limitations footer. When every pair finding
 * carries a severity, the pairs are ordered by it (rank, then
 * intra-document first, then original order); a mixed list keeps
 * its recorded order rather than being partially re-sorted. A
 * finding without an explanation renders exactly as it did
 * before the extension, so a non-audit bundle's text is
 * byte-identical to the pre-measure rendering.
 */
function renderFindings(findings: readonly AgentDataFinding[], goal = '', reportContext?: AgentAuditReportContext): string {
  const japanese = agentGoalRendersJapaneseLabels(goal);
  const hasPairs = findings.some((finding) => Boolean(finding.explanation));
  if (!hasPairs) {
    const segments = findings.map((finding) => {
      const source = [finding.file, finding.location].filter(Boolean).join(' ');
      const evidence = finding.evidence ? `「${finding.evidence}」` : '';
      return source || evidence ? `- ${finding.claim}（根拠: ${[source, evidence].filter(Boolean).join(' ')}）` : `- ${finding.claim}`;
    });
    return segments.join('\n');
  }
  const pairs = findings.filter((finding) => Boolean(finding.explanation));
  const rest = findings.filter((finding) => !finding.explanation);
  const sortable = pairs.every((finding) => Boolean(finding.severity));
  const orderedPairs = sortable
    ? pairs
      .map((finding, index) => ({ finding, index }))
      .sort((a, b) => {
        const rankDelta = (FINDING_SEVERITY_RANK[a.finding.severity ?? ''] ?? 9)
          - (FINDING_SEVERITY_RANK[b.finding.severity ?? ''] ?? 9);
        if (rankDelta !== 0) return rankDelta;
        const intraDelta = (a.finding.fileB && a.finding.fileB === a.finding.file ? 0 : 1)
          - (b.finding.fileB && b.finding.fileB === b.finding.file ? 0 : 1);
        if (intraDelta !== 0) return intraDelta;
        return a.index - b.index;
      })
      .map((entry) => entry.finding)
    : pairs;
  const segments = [
    renderFindingsHeader(orderedPairs, japanese, sortable),
    ...orderedPairs.map((finding, index) => renderFindingPair(finding, index + 1, japanese)),
    ...rest.map((finding) => {
      const source = [finding.file, finding.location].filter(Boolean).join(' ');
      const evidence = finding.evidence ? `「${finding.evidence}」` : '';
      return source || evidence ? `- ${finding.claim}（根拠: ${[source, evidence].filter(Boolean).join(' ')}）` : `- ${finding.claim}`;
    }),
    reportContext ? renderCoverageSection(reportContext, japanese) : renderFindingsFooter(japanese),
  ];
  return segments.join('\n\n');
}

/** The report context for a reconciler bundle, counted from
 * the bundle itself. */
function auditReportContextOf(bundle: AuditBundle): AgentAuditReportContext {
  const documents = [...new Set([
    ...bundle.values.map((entry) => entry.file),
    ...bundle.candidates.flatMap((candidate) => candidate.values.map((entry) => entry.file)),
  ].filter(Boolean))];
  return {
    documents,
    valuesCompared: bundle.values.length,
    groupsCompared: countAgentDataValueGroups(bundle.values, bundle.structure),
    exclusions: bundle.comparabilityExclusions,
  };
}

export type AgentDataCoverageFailure = Extract<AgentDataCoverageResult, { ok: false }>;

/**
 * The coverage failure message (Basel segment-2 fix, 案3): the
 * human-readable counts stay first — the failure code is the
 * message's leading token and the counts are what an operator
 * reads — and a fixed machine-readable parenthetical follows,
 * carrying the same breakdown plus the yardstick's scope and, for
 * a chunk-local failure, the step's chunk range, so the step
 * record's live detail can carry the breakdown in the same
 * "structure out of the message" pattern as the parse-failure
 * parenthetical. Counts and numeric column names only; key values
 * and row data never enter the message.
 */
/** Deterministic plain-decimal rendering for the coverage
 * message's numeric segment: at most four fractional digits, no
 * exponent, so the advancer's fixed-shape parser reads the value
 * back exactly. A sum outside the carried range (or not finite)
 * cannot be rendered in that shape and its detail entry is left
 * out of the message — the column still appears in numericMismatch
 * — rather than rounded into a wrong value. */
const MAX_COVERAGE_SUM_CARRIED = 1e15;

function formatCoverageSum(value: number): string | undefined {
  if (!Number.isFinite(value) || Math.abs(value) >= MAX_COVERAGE_SUM_CARRIED) return undefined;
  const text = value.toFixed(4);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

export function agentDataCoverageFailureMessage(
  scope: 'final' | 'local',
  coverage: AgentDataCoverageFailure,
  range?: { chunkOffset: number; chunkCount: number },
): string {
  const human = `AGENT_DATA_COVERAGE_INSUFFICIENT (対象${coverage.expected}件中${coverage.covered}件を処理、未処理${coverage.missing.length}件、重複${coverage.duplicated.length}件、対象外${coverage.unexpected.length}件、数値不一致${coverage.numericMismatch.length}件)`;
  const rangePart = range ? `, range=${range.chunkOffset}+${range.chunkCount}` : '';
  // The per-column sums ride the same parenthetical (coverage
  // observability follow-on, diagnosis 2026-11-23): for each
  // checked numeric column, `column:expected:output:difference:
  // unparseable`, so the step record can show how far the output
  // sum landed from the input's own sum and whether unreadable
  // values were excluded on the way — the two facts that separate
  // a digit-drop transcription error from a notation failure.
  // Deterministic aggregates only; no cell text ever enters here.
  const numericEntries: string[] = [];
  for (const detail of coverage.numericDetails) {
    const expected = formatCoverageSum(detail.expectedSum);
    const output = formatCoverageSum(detail.outputSum);
    const difference = formatCoverageSum(detail.difference);
    if (expected === undefined || output === undefined || difference === undefined) continue;
    numericEntries.push(`${detail.column}:${expected}:${output}:${difference}:${detail.unparseableCount}`);
  }
  const numericPart = numericEntries.length > 0 ? `, numeric=${numericEntries.join('|')}` : '';
  const machine = `(coverage: scope=${scope}${rangePart}, expected=${coverage.expected}, covered=${coverage.covered}, missing=${coverage.missing.length}, duplicated=${coverage.duplicated.length}, unexpected=${coverage.unexpected.length}, numericMismatch=${coverage.numericMismatch.join('|')}${numericPart})`;
  return `${human} ${machine}`;
}

/**
 * attachment_analyzer (design §3.3): the reading comprehension step.
 * Splits the set's texts deterministically (the same chunk list the
 * reader published), calls the model once per chunk in this step's
 * range through the shared failover adapter, merges with the previous
 * analyzer step's bundle when chained, and — on the step that
 * completes the range — verifies coverage deterministically before
 * anything is allowed downstream (§3.5.1). A chunk is never skipped
 * silently: a provider failure fails the step with the provider's own
 * code, and a schema-invalid response gets exactly one repair retry
 * before the step fails with AGENT_DATA_OUTPUT_INVALID (§4.2).
 */
export async function executeAttachmentAnalyzer(
  params: ToolParams,
  context?: AgentAttachmentToolContext,
): Promise<ToolResult> {
  const tool = 'attachment_analyzer' as const;
  // Dispatch timing collection (D7 countermeasure A): every model
  // dispatch this step makes appends its timing evidence here, in
  // dispatch order, and the result carries the list on success and
  // failure alike. Observability only — an empty list attaches
  // nothing, so a step whose executor reports no timing (an
  // injected double, a pre-dispatch refusal) returns results
  // identical to before, byte for byte.
  const modelCallTimings: AgentModelCallTiming[] = [];
  const fail = (message: string): ToolResult => ({
    ok: false,
    tool,
    message,
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  });
  const outputKind = typeof params.outputKind === 'string' && (OUTPUT_KINDS as readonly string[]).includes(params.outputKind)
    ? (params.outputKind as AgentDataOutputKind)
    : null;
  if (!outputKind) return fail('AGENT_ATTACHMENT_PARAMS_INVALID');
  const chunkOffset = typeof params.chunkOffset === 'number' && Number.isInteger(params.chunkOffset) && params.chunkOffset >= 0
    ? params.chunkOffset
    : null;
  const chunkCount = typeof params.chunkCount === 'number' && Number.isInteger(params.chunkCount) && params.chunkCount >= 1
    ? Math.min(params.chunkCount, AGENT_ATTACHMENT_MAX_CHUNKS_PER_STEP)
    : null;
  if (chunkOffset === null || chunkCount === null) return fail('AGENT_ATTACHMENT_PARAMS_INVALID');
  const goalInstruction = typeof params.instruction === 'string' ? params.instruction : '';
  // Structured-JSON deliverables (design AGENT_ARTIFACT_FORMAT_DESIGN_2026-11-21
  // §3.2): the plan names the report's required top-level keys, and the
  // analyzer's per-chunk shape grows typed findings plus resources and
  // remediations to fill them. A malformed value is treated as absent
  // (plain findings shape) — the document step still assembles from
  // whatever sections the bundle carries, and fails closed if the
  // required keys cannot be filled.
  const structuredJsonKeys = Array.isArray(params.structuredJsonKeys)
    ? (params.structuredJsonKeys as unknown[])
      .filter((key): key is string => typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      .slice(0, 12)
    : [];
  // Audit mode (misreading countermeasure design §2): the planner
  // marks analyzer steps of an inconsistency-audit goal, and only
  // those steps ask for — and validate — the explanation and the
  // layer-1 sections. Any other value, including absence, is the
  // pre-measure behavior exactly.
  const auditMode = params.auditMode === true;

  const loaded = await loadBoundData(tool, params, context);
  if ('failure' in loaded) return loaded.failure;
  const { view, files } = loaded.data;
  if (chunkOffset >= view.totalChunks) return fail('AGENT_ATTACHMENT_PARAMS_INVALID');
  const range = view.chunks.slice(chunkOffset, chunkOffset + chunkCount);
  const isFinalStep = chunkOffset + range.length >= view.totalChunks;

  let merged: ChunkOutput = {
    rows: [],
    findings: [],
    textParts: [],
    resources: [],
    remediations: [],
    values: [],
    structure: emptyAgentDataStructure(),
  };
  // The predecessor chain's recorded processed-chunk count: 0 for a
  // first step, the prior bundle's coverage count for a continuation,
  // and null when a continuation's bundle carries no count — the
  // file-name-key coverage gate treats null as unverifiable and
  // fails closed.
  let priorProcessedChunks: number | null = chunkOffset === 0 ? 0 : null;
  let priorDiscardedRows = 0;
  if (typeof params.content === 'string' && params.content.trim().length > 0) {
    const prior = parsePriorBundle(params.content, outputKind, view);
    if (!prior) return fail('AGENT_DATA_OUTPUT_INVALID');
    merged = prior;
    if (typeof prior.processedChunks === 'number') priorProcessedChunks = prior.processedChunks;
    if (typeof prior.discardedRows === 'number') priorDiscardedRows = prior.discardedRows;
  } else if (chunkOffset > 0) {
    // A continuation step without its predecessor's bundle would
    // silently drop the earlier chunks' work; refuse instead.
    return fail('AGENT_STEP_INPUT_UNAVAILABLE');
  }

  const modelCall = context?.modelCall ?? createAgentModelExecutor(context?.env ?? process.env);
  const sleepMs = context?.sleepMs ?? defaultSleepMs;
  // Timing capture sits BELOW the transient-retry caller, wrapped
  // around the raw executor, so every dispatch — including the
  // retries the caller performs internally and would otherwise
  // hide — appends exactly one entry, in dispatch order (D7
  // countermeasure A). The wrapper passes results through
  // untouched; a result without timing evidence adds nothing.
  const timedModelCall: AgentModelExecutor = async (input) => {
    const result = await modelCall(input);
    if (result.timing && modelCallTimings.length < MAX_AGENT_MODEL_CALL_TIMINGS_PER_STEP) {
      modelCallTimings.push(result.timing);
    }
    return result;
  };
  const callModelWithTransientRetry = createTransientRetryCaller(timedModelCall, sleepMs);
  // Execution trace (coverage observability follow-on, diagnosis
  // 2026-11-23): which route/model actually served this step's
  // chunk calls, and whether the parse repair retry ran. Until now
  // a coverage failure could not be attributed past "the model" —
  // the serving of the step that produced the rows was recorded
  // nowhere. The trace rides the same two carriers as the rest of
  // the step's observability: the success artifact's `execution`
  // block (the reconciler pattern) and a fixed parenthetical on
  // this step's failure messages (the parse-failure pattern); the
  // advancer reads both back into the step's live detail.
  // Identifiers and a boolean only — never a response body. A call
  // whose executor reports no serving (an injected double)
  // contributes nothing, so a step with no recorded serving
  // carries neither carrier and its messages stay byte-identical
  // to before this trace existed. A failed dispatch contributes
  // the servings of the attempts it actually exercised (see
  // noteExecutionServing), so a provider failure is traced in the
  // same shape as any later failure (D8).
  const executionServings: { providerId: string; modelId?: string }[] = [];
  let executionRepairRetried = false;
  const recordExecutionServing = (providerIdRaw: unknown, modelIdRaw: unknown): void => {
    if (typeof providerIdRaw !== 'string' || !ANALYZER_ATTEMPT_PROVIDER_ID_PATTERN.test(providerIdRaw)) return;
    const modelId = typeof modelIdRaw === 'string' && ANALYZER_ATTEMPT_MODEL_ID_PATTERN.test(modelIdRaw)
      ? modelIdRaw
      : undefined;
    if (executionServings.some((serving) => serving.providerId === providerIdRaw && serving.modelId === modelId)) return;
    if (executionServings.length >= ANALYZER_EXECUTION_SERVINGS_MAX) return;
    executionServings.push({ providerId: providerIdRaw, ...(modelId ? { modelId } : {}) });
  };
  const noteExecutionServing = (result: AgentModelCallResult): void => {
    if (result.ok === false) {
      // A dispatch that failed at the provider still exercised its
      // routes (D8): the attempts it actually dispatched join the
      // trace under the same whitelist the attempts segment applies
      // (a malformed entry or an unknown outcome contributes
      // nothing; a skipped route was never dispatched and is not a
      // serving). A step that dies on its first dispatch — the
      // production Basel shape, one invalid response before
      // anything succeeded — therefore carries an execution record
      // in the same shape as a step that fails later, instead of
      // the step record falling back to the attempts segment alone.
      // A failure carrying no attempt evidence (a plan-level
      // refusal, an injected double) contributes nothing, exactly
      // as before.
      for (const attempt of result.providerAttempts ?? []) {
        if (!attempt || typeof attempt !== 'object') continue;
        if (!ANALYZER_ATTEMPT_OUTCOMES.has(attempt.outcome) || attempt.outcome === 'skipped') continue;
        recordExecutionServing(attempt.providerId, attempt.modelId);
      }
      return;
    }
    if (result.serving) recordExecutionServing(result.serving.providerId, result.serving.modelId);
  };
  const executionParenthetical = (): string => (executionServings.length === 0
    ? ''
    : ` (execution: servings=${executionServings.map((serving) => `${serving.providerId}|${serving.modelId ?? '-'}`).join(',')}; repair=${executionRepairRetried ? 1 : 0})`);
  // Reference context (対策5): built once per step from the set's
  // file texts and attached to this step's primary-table chunk
  // calls only. Rows runs only — findings and text runs keep their
  // previous inputs exactly. An empty result (no reference tables)
  // leaves every call unchanged.
  const referenceContext = outputKind === 'rows'
    ? buildAgentReferenceContext(files, view.primaryFileName)
    : '';
  const instruction = analyzerInstruction(
    outputKind,
    goalInstruction,
    view,
    structuredJsonKeys.length > 0 ? structuredJsonKeys : undefined,
    auditMode,
    referenceContext.length > 0,
  );
  // Inter-chunk interval (design §2-E): while its switch is on, the
  // sends of one step are spaced by AGENT_ANALYZER_CHUNK_INTERVAL_MS
  // (between chunks only — never before the step's first chunk, and
  // never between a chunk's first call and its repair call, which are
  // one chunk's business). Read from the same env the model executor
  // is built from, so a test's injected env governs both.
  const chunkIntervalOn = agentAnalyzerChunkIntervalEnabled(context?.env ?? process.env);
  // The primary-table contract's per-step state (Basel segment-2
  // fix): the rows this step obtained from primary-table chunks —
  // the chunk-local yardstick's numerator (案2) — and the count of
  // rows discarded from non-primary chunks (案1). Both stay empty
  // unless the set's rows yardstick is a real table key.
  const primaryFileName = view.primaryFileName;
  const stepPrimaryRows: AgentDataRow[] = [];
  let discardedRowsThisStep = 0;
  let isFirstChunkOfStep = true;
  // Budget preflight and budget_truncated split (adjudication
  // 2026-11-29): each chunk is priced before its first call and,
  // when its reserved budget exceeds the completion budget its
  // calls are guaranteed, split into 10–15-item pieces up front
  // (planAnalyzerChunkPieces). A call the provider cut short —
  // the failure diagnostic's finish reason is 'length' — is a
  // budget_truncated EXECUTION failure, never an item failure:
  // the piece is split and re-run instead of failing its items,
  // bounded by AGENT_ANALYZER_BUDGET_SPLIT_MAX_DEPTH; a piece
  // that still truncates at the bound fails the step under
  // AGENT_DATA_BUDGET_TRUNCATED, a code distinct from the
  // content failure AGENT_DATA_OUTPUT_INVALID so the record
  // keeps execution failures and item failures apart.
  type ChunkCallOutcome =
    | { kind: 'ok'; output: ChunkOutput }
    | { kind: 'failed'; result: ToolResult }
    | { kind: 'budget_truncated'; failure: Extract<AgentModelCallResult, { ok: false }> };
  const isBudgetTruncated = (result: Extract<AgentModelCallResult, { ok: false }>): boolean =>
    result.providerFailureDetail?.finishReason === 'length';
  const callChunk = async (chunk: AgentDataChunk): Promise<ChunkCallOutcome> => {
    const userText = chunkModelInput(view, chunk, referenceContext);
    // The chunk's global index rides every call for this chunk —
    // first attempt and repair alike — so the alternating allocation
    // (design §2-C) assigns the chunk deterministically, including
    // across a resume that replays the step.
    const first = await callModelWithTransientRetry({ instruction, userText, goal: goalInstruction, chunkIndex: chunk.index });
    noteExecutionServing(first);
    if (first.ok === false) {
      if (isBudgetTruncated(first)) return { kind: 'budget_truncated', failure: first };
      return { kind: 'failed', result: fail(analyzerProviderFailureMessage(first) + executionParenthetical()) };
    }
    const firstParsed = parseChunkOutputDetailed(outputKind, first.text, view, { auditMode });
    let output: ChunkOutput | null = firstParsed.ok ? firstParsed.output : null;
    if (firstParsed.ok === false) {
      // Exactly one repair retry (§4.2), now told which validation
      // condition rejected the first response (Basel fix D): the
      // generic "return JSON" wording made a model resubmit the same
      // shape — for a fragment with no key-bearing target, the same
      // failing rows — because nothing named the actual defect.
      executionRepairRetried = true;
      const repair = await callModelWithTransientRetry({
        instruction: `${instruction}${parseFailureRepairGuidance(firstParsed.reason, outputKind, view)}`,
        userText,
        goal: goalInstruction,
        chunkIndex: chunk.index,
      });
      noteExecutionServing(repair);
      if (repair.ok === false) {
        if (isBudgetTruncated(repair)) return { kind: 'budget_truncated', failure: repair };
        return { kind: 'failed', result: fail(analyzerProviderFailureMessage(repair) + executionParenthetical()) };
      }
      const repairParsed = parseChunkOutputDetailed(outputKind, repair.text, view, { auditMode });
      if (repairParsed.ok === false) {
        // Observability (Basel fix, diagnosis §4): the terminal code
        // stays AGENT_DATA_OUTPUT_INVALID — the advancer's code
        // extraction reads the leading token, exactly as it does for
        // the coverage failure below — and the message additionally
        // names the chunk's global index and the parse-failure
        // reason, never the response body, so the step record can
        // say which chunk failed and why.
        return { kind: 'failed', result: fail(`AGENT_DATA_OUTPUT_INVALID (chunk ${chunk.index}, parse: ${repairParsed.reason})${executionParenthetical()}`) };
      }
      output = repairParsed.output;
    }
    if (!output) return { kind: 'failed', result: fail('AGENT_DATA_OUTPUT_INVALID' + executionParenthetical()) };
    return { kind: 'ok', output };
  };
  const processChunkPiece = async (
    piece: AgentDataChunk,
    depth: number,
    onlyKeys?: ReadonlySet<string>,
  ): Promise<ToolResult | null> => {
    const outcome = await callChunk(piece);
    if (outcome.kind === 'ok') {
      // DR-G17 recovery calls ask about a named key set: rows the
      // answer carries beyond that set are the model re-emitting
      // rows it was not asked about, and merging them would
      // duplicate keys an earlier call already produced. The
      // filter applies only to those calls; a step's ordinary
      // calls keep their full output, and the coverage gate keeps
      // judging unexpected keys exactly as before.
      if (onlyKeys) {
        outcome.output.rows = outcome.output.rows.filter((row) => onlyKeys.has(row[view.keyField]));
      }
      mergeChunkOutput(outcome.output, piece);
      // Completeness recovery (DR-G17): a primary-table piece's
      // answer can be parseable yet omit some — or all — of the
      // piece's keyed rows (production Basel, 2026-12-01: a chunk
      // of 21 rows answered with none of them; an empty rows array
      // is a legitimate answer for a reference fragment, so the
      // parse cannot reject it, and until now nothing between the
      // parse and the step-end coverage gate compared the answer
      // against the piece's own keys — the deficiency surfaced
      // only as the whole step's terminal failure). The piece is
      // therefore re-asked about exactly the rows it is missing,
      // as a restricted sub-piece holding only those rows; a piece
      // that comes back with none of its rows is split in half
      // first, the shape the budget_truncated path below uses.
      // The recovery is bounded by the same depth bound and
      // changes no judgment: what it cannot recover, the step-end
      // coverage gate still refuses, with its canonical message.
      if (outputKind === 'rows' && depth < AGENT_ANALYZER_BUDGET_SPLIT_MAX_DEPTH) {
        const pieceKeys = piece.rowKeys ?? [];
        if (pieceKeys.length > 0) {
          const present = new Set(outcome.output.rows.map((row) => row[view.keyField]));
          const missing = pieceKeys.filter((key) => !present.has(key));
          if (missing.length > 0) {
            const targets: AgentDataChunk[] = [];
            if (missing.length === pieceKeys.length && missing.length > 1) {
              for (const half of splitAnalyzerChunkByRows(piece, Math.ceil(pieceKeys.length / 2))) {
                if (half !== piece) targets.push(half);
              }
            } else {
              const restricted = restrictAnalyzerChunkToRowKeys(piece, missing);
              if (restricted) targets.push(restricted);
            }
            const missingSet = new Set(missing);
            for (const target of targets) {
              const failure = await processChunkPiece(target, depth + 1, missingSet);
              if (failure) return failure;
            }
          }
        }
      }
      return null;
    }
    if (outcome.kind === 'failed') return outcome.result;
    // budget_truncated: split and re-run; the items are not
    // failed. Only row-bearing pieces can split — a piece with
    // at most one row, or the depth bound, ends the splitting
    // and the step fails as an execution failure. The terminal
    // message keeps the 案C failure detail of the last truncated
    // dispatch (finish reason and reasoning tokens), so the
    // record still says the budget went to reasoning even
    // though the failure's code is now the budget one.
    const rows = piece.rowKeys?.length ?? 0;
    if (depth < AGENT_ANALYZER_BUDGET_SPLIT_MAX_DEPTH && rows > 1) {
      const halves = splitAnalyzerChunkByRows(piece, Math.ceil(rows / 2));
      if (halves.length >= 2) {
        for (const half of halves) {
          const failure = await processChunkPiece(half, depth + 1, onlyKeys);
          if (failure) return failure;
        }
        return null;
      }
    }
    return fail(`AGENT_DATA_BUDGET_TRUNCATED (chunk ${piece.index})${analyzerProviderFailureDetailParenthetical(outcome.failure)}${executionParenthetical()}`);
  };
  // Per-file seed contexts for the step (stage 3 relay fix):
  // the discloser line lives in a file's first chunk while the
  // tables it names sit in later chunks; the context is computed
  // once per file from the view's chunks and cached here.
  const seedFileContexts = new Map<string, AgentDataSeedContext>();
  const mergeChunkOutput = (output: ChunkOutput, chunk: AgentDataChunk): void => {
    if (outputKind === 'rows' && primaryFileName !== undefined && chunk.fileName !== primaryFileName) {
      // Primary-table contract (Basel segment-2 fix, 案1): in a
      // keyed rows run only the primary table's chunks are
      // extraction targets. Rows a non-primary chunk produced —
      // reference-table rows, the output schema's sample rows —
      // are discarded deterministically instead of being merged,
      // where they would otherwise surface at the final step as
      // unexpected keys and numeric mismatches no segment could be
      // blamed for. The discard is counted, never silent: the
      // bundle's coverage block carries the chain's total. Rows
      // the model fabricates inside a primary chunk still fail
      // coverage exactly as before — the fail-closed judgment is
      // unchanged inside the primary table's range.
      discardedRowsThisStep += output.rows.length;
    } else {
      merged.rows.push(...output.rows);
      if (outputKind === 'rows' && primaryFileName !== undefined) stepPrimaryRows.push(...output.rows);
    }
    merged.findings.push(...output.findings);
    merged.textParts.push(...output.textParts);
    // Structured sections merge with dedupe (a resource named in
    // several chunks is one resource; the same remediation proposed
    // twice is one action). Order is first-seen order.
    for (const resource of output.resources) {
      const key = `${resource.kind}|${resource.name}|${resource.namespace}`;
      if (!merged.resources.some((existing) => `${existing.kind}|${existing.name}|${existing.namespace}` === key)) {
        merged.resources.push(resource);
      }
    }
    for (const remediation of output.remediations) {
      if (!merged.remediations.some((existing) => existing.action === remediation.action)) {
        merged.remediations.push(remediation);
      }
    }
    // Layer-1 audit sections merge only in audit mode: values with
    // exact-duplicate removal (the same value reported by two
    // chunks is one row of the table), the structure map with the
    // deterministic first-seen merge.
    if (auditMode && outputKind === 'findings') {
      for (const value of output.values) {
        // The dedupe key carries the basis (M-1): the same value
        // stated for two different bases is two rows of the
        // table, not a duplicate.
        const key = `${value.entity}|${value.attribute}|${value.value}|${value.file}|${value.location}|${value.basis ?? ''}`;
        if (!merged.values.some((existing) => `${existing.entity}|${existing.attribute}|${existing.value}|${existing.file}|${existing.location}|${existing.basis ?? ''}` === key)) {
          merged.values.push(value);
        }
      }
      merged.structure = mergeAgentDataStructures(merged.structure, output.structure);
      // C1/C2 (diagnosis 2026-11-26): deterministic numeric seeds
      // from this chunk's own text, merged into the value table
      // beside the model's rows — the model drops numbers the
      // fragmentation splits across lines, the seeds do not — and
      // a seed corrects a model row's entity when the row's own
      // subject says otherwise. Seeds never change the findings
      // or the rendered content, only the table the deterministic
      // candidate computation reads.
      let fileSeedContext = seedFileContexts.get(chunk.fileName);
      if (!fileSeedContext) {
        fileSeedContext = extractAgentDataFileSeedContext(view.chunks, chunk.fileName);
        seedFileContexts.set(chunk.fileName, fileSeedContext);
      }
      merged.values = applyAgentDataValueSeeds(merged.values, extractAgentDataValueSeeds(chunk, fileSeedContext), merged.structure);
    }
  };

  for (const chunk of range) {
    if (!isFirstChunkOfStep && chunkIntervalOn) await sleepMs(AGENT_ANALYZER_CHUNK_INTERVAL_MS);
    isFirstChunkOfStep = false;
    // The preflight's pieces of this chunk are one chunk's
    // business — like a first call and its repair, no interval
    // separates them.
    const pieces = planAnalyzerChunkPieces(chunk, ORIGIN_ANALYZER_CHUNK_COMPLETION_FLOOR_TOKENS);
    for (const piece of pieces) {
      const failure = await processChunkPiece(piece, 0);
      if (failure) return failure;
    }
  }

  // Location conversion (M-3, rerun diagnosis 2026-11-27): on
  // the step that completes the set, the merged value table's
  // chunk/line citations become document page citations,
  // deterministically, before the bundle below computes the
  // candidates from the table — so the candidates, the pickups
  // built from them and the recorded table all carry the one
  // converted form. A location the conversion cannot resolve
  // keeps its recorded form; no page is ever invented.
  if (isFinalStep && auditMode && outputKind === 'findings') {
    const resolveLocation = createAgentLocationPageResolver(view.chunks);
    merged.values = merged.values.map((entry) => {
      const location = resolveLocation(entry.location);
      return location === entry.location ? entry : { ...entry, location };
    });
    // Sentence contexts (external evaluation stage 2,
    // 2026-12-02): with locations in their final page form, each
    // value gets the sentence it stands in, sliced by the
    // program from the file's own text (the set's chunks
    // concatenated in order). A value that cannot be located
    // verbatim keeps no context; its citation falls back to the
    // recorded value alone.
    const fileTexts = new Map<string, string>();
    for (const chunk of view.chunks) {
      fileTexts.set(chunk.fileName, (fileTexts.get(chunk.fileName) ?? '') + chunk.text);
    }
    merged.values = merged.values.map((entry) => {
      if (entry.context) return entry;
      const text = fileTexts.get(entry.file);
      if (!text) return entry;
      const context = sliceAgentValueSentenceContext(text, entry.value, entry.location);
      return context ? { ...entry, context } : entry;
    });
  }

  // Business-line department check (B-2, rerun diagnosis
  // 2026-11-27): on the final rows step, the merged rows are
  // checked against the department → business-line mapping the
  // set itself declares, in the same position the numeric copy
  // occupies for copied numbers — after the merge, before the
  // bundle renders the rows, so the artifact, the gates and the
  // record all see the checked rows. Null for every set that
  // carries no such mapping: their bundles stay byte-identical.
  const businessLineCheck = isFinalStep && outputKind === 'rows'
    ? applyBusinessLineDepartmentCheck({
        files,
        rows: merged.rows,
        keyField: view.keyField,
        requiredOutputColumns: view.requiredOutputColumns,
      })
    : null;

  // Event-category check (stage 2, 2026-12-02): the same
  // position for the loss-event category — the deterministic
  // signal rules (fraud actor / intent / primary cause) run on
  // the merged rows next to B-2, so the artifact, the gates and
  // the record all see the checked categories. Null for every
  // set that carries no event-description table.
  const eventCategoryCheck = isFinalStep && outputKind === 'rows'
    ? applyEventCategoryCheck({
        files,
        rows: merged.rows,
        keyField: view.keyField,
        requiredOutputColumns: view.requiredOutputColumns,
      })
    : null;

  // Diagnostic bundle (K-17 target B, design AGENT_K17_FAILED_STEP_
  // ARTIFACT_DESIGN_2026-11-24 §2/§5): the artifact this step has
  // computed from the merge so far, built by exactly the code the
  // success return below uses. The post-merge gates after this
  // point — chunk-local coverage, the final coverage verification,
  // the required-columns check — refuse the step AFTER the bundle
  // exists; their failures attach the bundle on the result's
  // diagnostic channel so the rows that were actually produced
  // survive for diagnosis (which rows are missing, which values
  // diverge), instead of only the failure message's aggregates.
  // The attachment changes nothing about the failure itself: ok
  // stays false, the code and message are byte-identical, and the
  // bundle never becomes the step's artifact — the executor keeps
  // it off the dataflow channel, so no later step can consume it.
  const buildBundleArtifact = (): string => {
    const content = outputKind === 'rows'
      ? renderAgentDataRowsCsv(view, merged.rows)
      : outputKind === 'findings'
        ? renderFindings(merged.findings, goalInstruction)
        : merged.textParts.join('\n\n');
    return JSON.stringify({
      kind: 'data-analysis',
      content,
      outputKind,
      ...(outputKind === 'rows' ? { rows: merged.rows } : {}),
      ...(outputKind === 'findings' ? { findings: merged.findings } : {}),
      // Structured sections ride the bundle only when the plan asked
      // for them; other runs keep the previous bundle shape.
      ...(outputKind === 'findings' && structuredJsonKeys.length > 0
        ? { resources: merged.resources, remediations: merged.remediations }
        : {}),
      // Layer-1 audit sections ride the bundle only in audit mode;
      // the mismatch candidates are computed once, deterministically,
      // on the step that completes the set — intermediate bundles
      // carry the table and the map the final step cross-checks.
      ...(outputKind === 'findings' && auditMode
        ? {
            values: merged.values,
            structure: merged.structure,
            ...(isFinalStep
              ? {
                  candidates: computeAgentDataValueMismatches(merged.values, merged.structure),
                  comparabilityExclusions: computeAgentDataComparabilityExclusions(merged.values, merged.structure),
                  // The value table's recorded summary (対策1(d)):
                  // computed on the same final step as the
                  // candidates, from the same merged table.
                  valueTable: summarizeAgentDataValueTable(merged.values, merged.structure),
                }
              : {}),
          }
        : {}),
      ...(outputKind === 'rows' && Object.keys(view.aggregates).length > 0 ? { aggregates: view.aggregates } : {}),
      // BIA inputs (failure diagnosis 2026-11-24, 対策6): when the
      // set carries a readable Basel parameter table, its parsed
      // inputs ride the FINAL rows bundle so the capital-calculation
      // document step assembles its file deterministically from
      // them. The inputs are the set's own numbers, parsed by a pure
      // function — the model never sees this block and never
      // computes the capital. Sets without the table's shape carry
      // nothing and their bundles stay byte-identical.
      ...(outputKind === 'rows' && isFinalStep
        ? (() => {
            const biaInputs = parseBaselBiaInputs(files);
            return biaInputs ? { biaInputs } : {};
          })()
        : {}),
      // Business-line check record (B-2): the corrections the
      // deterministic department check applied and the
      // departments it left unmapped, identifiers only — present
      // exactly when the set carries a department mapping.
      ...(businessLineCheck ? { businessLineCheck } : {}),
      // Event-category check record (stage 2): per-event EL
      // basis — corrections with their rule, flags with their
      // reason — present exactly when the set carries an
      // event-description table.
      ...(eventCategoryCheck ? { eventCategoryCheck } : {}),
      coverage: {
        totalChunks: view.totalChunks,
        processedChunks: chunkOffset + range.length,
        ...(outputKind === 'rows' && !agentDataUsesFileNameKeys(view) ? { keyCount: view.expectedKeys.length } : {}),
        // Rows discarded under the primary-table contract (案1),
        // accumulated across the chain so the final bundle keeps the
        // total observable. Observability only — never a gate.
        ...(outputKind === 'rows' ? { discardedRows: priorDiscardedRows + discardedRowsThisStep } : {}),
      },
      // Execution trace (see the trace note at the chunk loop): the
      // servings this step's calls actually used and whether the
      // repair retry ran, read back by the advancer into the step's
      // live detail. Present only when a serving was recorded.
      ...(executionServings.length > 0
        ? { execution: { servings: executionServings, repairRetried: executionRepairRetried } }
        : {}),
      chunkRange: { offset: chunkOffset, count: range.length },
    });
  };
  const failWithDiagnosticBundle = (message: string): ToolResult => ({
    ok: false,
    tool,
    message,
    diagnosticArtifact: buildBundleArtifact(),
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  });

  // Chunk-local coverage (Basel segment-2 fix, 案2): a step whose
  // range completes primary-table chunks must account for exactly
  // those chunks' keys and numeric subtotals from its own output.
  // The final whole-set verification below remains the last gate,
  // unchanged in meaning.
  if (outputKind === 'rows' && primaryFileName !== undefined) {
    // Deterministic numeric copy (Basel coverage diagnosis
    // 2026-11-24, 案1): this step's primary rows take their
    // declared numeric columns from the input itself, by key —
    // never from the model's transcription — before the local
    // gate below verifies them. The step's rows are the same
    // objects the merge holds, so the final gate and the
    // rendered artifact inherit the copied values; the final
    // step re-applies the copy to the whole merge regardless.
    applyAgentDataNumericCopy(view, stepPrimaryRows);
    const primaryChunksInRange = range.filter((chunk) => chunk.fileName === primaryFileName);
    if (primaryChunksInRange.length > 0) {
      const localCoverage = verifyAgentDataLocalCoverage(view, primaryChunksInRange, stepPrimaryRows);
      if (localCoverage.ok === false) {
        return failWithDiagnosticBundle(agentDataCoverageFailureMessage('local', localCoverage, { chunkOffset, chunkCount: range.length }) + executionParenthetical());
      }
    }
  }

  if (isFinalStep && outputKind === 'rows') {
    if (agentDataUsesFileNameKeys(view)) {
      // Prose branch of the coverage gate (design §3.5.1): with no
      // table key, the yardstick is the deterministic processed
      // chunk range — the predecessor chain's recorded count plus
      // this step's range must equal the set's total, and the merged
      // rows must not be empty. The old file-name key multiset asked
      // independent per-chunk calls to emit each file name exactly
      // once, which a multi-chunk file makes unsatisfiable.
      const processedChunks = priorProcessedChunks === null ? -1 : priorProcessedChunks + range.length;
      const chunkCoverage = verifyAgentDataChunkCoverage(view, processedChunks, merged.rows.length);
      if (chunkCoverage.ok === false) {
        return failWithDiagnosticBundle(`AGENT_DATA_COVERAGE_INSUFFICIENT (対象${chunkCoverage.expectedChunks}チャンク中${Math.max(0, chunkCoverage.processedChunks)}チャンクを処理、行${chunkCoverage.rowCount}件)${executionParenthetical()}`);
      }
    } else {
      // Deterministic numeric copy (diagnosis 案1) over the
      // whole merge, before the final gate: this step's own rows
      // were already copied above and re-applying is idempotent;
      // rows a predecessor bundle carried in are covered here.
      applyAgentDataNumericCopy(view, merged.rows);
      const coverage = verifyAgentDataCoverage(view, merged.rows);
      if (coverage.ok === false) {
        return failWithDiagnosticBundle(agentDataCoverageFailureMessage('final', coverage) + executionParenthetical());
      }
    }
  }

  // Required output columns (failure diagnosis 2026-11-24, 対策4):
  // when the set carries an output schema, the final rows must
  // carry its columns on every row. The coverage gates above judge
  // the input's own yardstick (keys and copied numbers); they say
  // nothing about derived columns, so a run whose rows were the
  // input copied verbatim — no classification columns at all —
  // passed them and "completed" (production Basel, scored Fail/0).
  // This check is the schema contract's gate half: fail closed,
  // naming the missing columns, instead of completing.
  if (isFinalStep && outputKind === 'rows') {
    const missingColumns = findMissingAgentDataRequiredColumns(view, merged.rows);
    if (missingColumns.length > 0) {
      return failWithDiagnosticBundle(`AGENT_DATA_REQUIRED_COLUMNS_MISSING (columns: ${missingColumns.join(', ')})${executionParenthetical()}`);
    }
  }

  const artifact = buildBundleArtifact();
  return {
    ok: true,
    tool,
    artifact,
    message: `Attachment data analyzed (${chunkOffset + range.length}/${view.totalChunks} chunk(s)).`,
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  };
}

/**
 * The closed set of drop-reason categories the reconciliation
 * records (design §2 layer 2, observability): why a finding did
 * not survive the pairing discipline, in the failure-type
 * vocabulary of the diagnosis (協議混同／主体混同／略称／定型開示／
 * 対なし). Anything outside the set is not a recorded reason.
 */
export const AGENT_RECONCILIATION_DROP_REASONS: readonly string[] = [
  'agreement-mismatch',
  'entity-mismatch',
  'abbreviation',
  'boilerplate',
  'no-pair',
  'other',
];

/**
 * The reconciliation's recorded outcome (design §2 layer 2,
 * observability): counts only — never finding text — carried in
 * the output bundle and read back into the step's live detail by
 * the advancer, in the same style as the coverage breakdown.
 * `failed` marks a shadow run whose reconciliation could not be
 * judged (provider failure or unparseable output): shadow never
 * fails a run or changes its deliverable, so the failure is
 * recorded here instead. `failureCode` names why it could not be
 * judged (function inspection 2026-11-25, D4): the code the step
 * would have failed with under enforce — the provider's own code
 * for a provider failure, AGENT_RECONCILIATION_OUTPUT_INVALID
 * for output that stayed unparseable after the repair retry, or
 * AGENT_RECONCILIATION_NO_FINDINGS when candidates existed but
 * no finding survived the discipline. Until now `failed` was
 * recorded without its reason, so each shadow failure spent the
 * observation the mode exists to collect: the enforce decision
 * could not tell a provider outage from an output-shape problem
 * from an empty judgment. Present only with `failed`.
 */
export type AgentDataReconciliationSummary = {
  mode: 'shadow' | 'enforce';
  candidateCount: number;
  keptCount: number;
  droppedCount: number;
  droppedReasons: Record<string, number>;
  pickedUpCount: number;
  failed?: boolean;
  failureCode?: string;
  /**
   * Which original findings the judgment kept and dropped, by
   * their index in the source bundle, with the drop reasons
   * (failure diagnosis 2026-11-24, 対策1(a)). Indexes and reason
   * tokens are not finding text, so carrying them does not break
   * the counts-only discipline the record layer keeps — but
   * without them the shadow observation could not answer its own
   * question (the production M&A run kept 2 of 5 findings, at
   * least one of them necessarily a misreading, and which two was
   * unrecoverable from the record). Present only when the
   * reconciliation was actually judged; a shadow failure that
   * could not judge carries neither list.
   */
  keptIndexes?: number[];
  droppedIndexes?: { index: number; reason: string; canonicalReason?: string }[];
  /**
   * Findings the pair gate's citation re-link repaired and
   * kept (circuit-breaker design, adjudication 2026-11-29).
   * Present only when the reconciliation was judged and the
   * bundle carried the audit sections the gate anchors against.
   */
  relinkedCount?: number;
  /**
   * The circuit breaker (adjudication 2026-11-29): candidates
   * existed but the gate passed zero, so instead of an empty
   * delivery the run delivered the last snapshot that passed
   * the deterministic gates — the merged findings — with this
   * record attached. Present only when it tripped.
   */
  circuitBreaker?: { tripped: true; deliveredSnapshot: 'merged' };
};

type AuditBundle = {
  findings: AgentDataFinding[];
  values: AgentDataValue[];
  structure: AgentDataStructure;
  candidates: AgentDataValueMismatch[];
  comparabilityExclusions: AgentDataComparabilityExclusion[];
  /** Whether the source bundle carried the layer-1 sections at
   * all: the pass-through forms re-emit them only when present,
   * so a bundle without them keeps its shape. */
  hasAuditSections: boolean;
  coverage?: unknown;
  chunkRange?: unknown;
};

function parseAuditBundle(content: string, view: AgentAttachmentDataView): AuditBundle | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  if (raw.kind !== 'data-analysis' || raw.outputKind !== 'findings') return null;
  const prior = parsePriorBundle(content, 'findings', view);
  if (!prior) return null;
  const isPlain = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  return {
    findings: prior.findings,
    values: prior.values,
    structure: prior.structure,
    candidates: prior.candidates ?? [],
    comparabilityExclusions: prior.comparabilityExclusions ?? [],
    hasAuditSections: 'values' in raw || 'structure' in raw || 'candidates' in raw,
    ...(isPlain(raw.coverage) ? { coverage: raw.coverage } : {}),
    ...(isPlain(raw.chunkRange) ? { chunkRange: raw.chunkRange } : {}),
  };
}

function reconcilerInstruction(goalInstruction: string): string {
  const head = 'あなたは監査所見の照合担当です。与えられた所見リスト・値の食い違い候補・構造マップだけを使い、JSONだけを返してください。説明文やコードフェンスは付けないでください。生の文書本文は渡されていません。引用は素材に載っているものだけを使い、新しい引用や値を作らないでください。';
  const discipline = '所見を残す条件（対の規律）: (1) 1つの属性（金額・比率・資金源泉・日付など）が明示されていること。(2) 比較の両辺が同一の主体・同一の合意の範囲に属すること（構造マップで確認し、範囲が不明なものは落とすこと）。(3) 食い違う2値が、それぞれ異なる引用（異なる文書、または同一文書内の異なる箇所）で示されていること。(4) 手続き未了などの定型の状況開示だけで、他文書が異なる状態を述べていないものは不整合ではないこと。(5) 略称は構造マップの定義で解決してから比較すること。';
  const shape = '出力形式: {"findings":[{"claim":"所見","explanation":"なぜ矛盾と言えるのかの説明","evidence":"引用1","file":"ファイル名1","location":"場所1","evidenceB":"引用2","fileB":"ファイル名2","locationB":"場所2","source":{"kind":"kept","index":0}}],"dropped":[{"index":0,"reason":"no-pair"}]}。findingsには吟味済みの所見だけを入れ、各所見にsource（元の所見は{"kind":"kept","index":元の番号}、候補から作った所見は{"kind":"candidate","index":候補の番号}）を付けてください。droppedには落とした元の所見の番号と理由（agreement-mismatch／entity-mismatch／abbreviation／boilerplate／no-pair／other）を入れてください。値の食い違い候補のうち対の規律を満たすものは所見化してください。';
  const budget = AGENT_ATTACHMENT_INSTRUCTION_TOTAL_MAX_CHARS - head.length - discipline.length - shape.length - '依頼: '.length;
  const clipped = clipAgentAttachmentInstruction(
    goalInstruction,
    Math.max(0, Math.min(AGENT_ATTACHMENT_INSTRUCTION_MAX_CHARS, budget)),
  );
  return `${head}${discipline}${shape}依頼: ${clipped}`;
}

/**
 * The reconciliation's model input: the merged findings (numbered,
 * so the output can name them), the deterministic candidates and
 * the structure map — never raw chunk text. Field lengths are the
 * stored caps, with claim and explanation additionally clipped
 * for input size only; the bundle keeps the full text.
 */
function reconcilerMaterials(bundle: AuditBundle): string {
  const findings = bundle.findings.map((finding, index) => ({
    index,
    claim: finding.claim.slice(0, 500),
    ...(finding.explanation ? { explanation: finding.explanation.slice(0, 800) } : {}),
    evidence: finding.evidence,
    file: finding.file,
    location: finding.location,
    ...(finding.evidenceB ? { evidenceB: finding.evidenceB } : {}),
    ...(finding.fileB ? { fileB: finding.fileB } : {}),
    ...(finding.locationB ? { locationB: finding.locationB } : {}),
  }));
  return JSON.stringify({ findings, candidates: bundle.candidates, structure: bundle.structure });
}

/** Where one vetted finding came from: a kept original (by its
 * index in the source bundle) or a value-mismatch candidate it
 * was built from (by the candidate's index). Carried per finding
 * so the pair gate (D3) can anchor each finding to the pair it
 * claims descent from. */
export type AgentReconciliationFindingSource = { kind: 'kept' | 'candidate'; index: number };

export type AgentReconciliationParseResult =
  | {
      ok: true;
      findings: AgentDataFinding[];
      /** Aligned with `findings`: each vetted finding's source. */
      sources: AgentReconciliationFindingSource[];
      dropped: { index: number; reason: string }[];
      keptCount: number;
      /** The kept originals' indexes, ascending (対策1(a)). */
      keptIndexes: number[];
      pickedUpCount: number;
    }
  | { ok: false };

/**
 * Validates the reconciliation model's output against the pairing
 * discipline's mechanical half: every vetted finding must carry a
 * claim, an explanation and TWO citations (the discipline's rule
 * 3 — a finding whose pair cannot be shown is not vetted), and
 * must name its source — a kept original (index in range, no
 * duplicates) or a candidate it was built from (index in range).
 * The semantic half (same entity, same agreement, boilerplate
 * judgment) is the model's, instructed above; whether the cited
 * pair actually stands in the value table is NOT judged here —
 * that half is deterministic and applied by the pair gate
 * (applyAgentDataPairGate) on the parsed result. Dropped entries are
 * observability: malformed ones are discarded, never fatal, and
 * an index that was also kept is kept (the kept list wins).
 */
export function parseReconciliationOutput(
  text: string,
  originalCount: number,
  candidateCount: number,
): AgentReconciliationParseResult {
  const parsed = extractJsonObject(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.findings)) return { ok: false };
  const findings: AgentDataFinding[] = [];
  const sources: AgentReconciliationFindingSource[] = [];
  const keptIndexes = new Set<number>();
  let pickedUpCount = 0;
  for (const raw of record.findings) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
    const item = raw as Record<string, unknown>;
    const claim = typeof item.claim === 'string' ? item.claim.trim() : '';
    const explanation = typeof item.explanation === 'string' ? item.explanation.trim().slice(0, 1000) : '';
    const evidence = typeof item.evidence === 'string' ? item.evidence.trim().slice(0, 200) : '';
    const evidenceB = typeof item.evidenceB === 'string' ? item.evidenceB.trim().slice(0, 200) : '';
    // A missing second citation no longer invalidates the whole
    // output (circuit-breaker design, adjudication 2026-11-29):
    // a forgotten citation is the pair gate's re-link job, and
    // where the table cannot repair it the gate drops that one
    // finding with the canonical filter_miss — it is not a
    // parse failure of every other finding the model vetted.
    if (!claim || !explanation || !evidence) return { ok: false };
    const source = item.source;
    if (!source || typeof source !== 'object' || Array.isArray(source)) return { ok: false };
    const sourceRecord = source as Record<string, unknown>;
    const index = typeof sourceRecord.index === 'number' && Number.isInteger(sourceRecord.index)
      ? sourceRecord.index
      : -1;
    if (sourceRecord.kind === 'kept') {
      if (index < 0 || index >= originalCount || keptIndexes.has(index)) return { ok: false };
      keptIndexes.add(index);
      sources.push({ kind: 'kept', index });
    } else if (sourceRecord.kind === 'candidate') {
      if (index < 0 || index >= candidateCount) return { ok: false };
      pickedUpCount += 1;
      sources.push({ kind: 'candidate', index });
    } else {
      return { ok: false };
    }
    const type = typeof item.type === 'string' && item.type.trim() ? item.type.trim().slice(0, 80) : undefined;
    const severity = validFindingSeverity(item.severity);
    findings.push({
      claim,
      evidence,
      file: typeof item.file === 'string' ? item.file.trim() : '',
      location: typeof item.location === 'string' ? normalizeAgentDataLocation(item.location) : '',
      explanation,
      evidenceB,
      fileB: typeof item.fileB === 'string' ? item.fileB.trim() : '',
      locationB: typeof item.locationB === 'string' ? normalizeAgentDataLocation(item.locationB) : '',
      ...(type ? { type } : {}),
      ...(severity ? { severity } : {}),
    });
  }
  const dropped: { index: number; reason: string }[] = [];
  if (Array.isArray(record.dropped)) {
    for (const raw of record.dropped) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const index = typeof item.index === 'number' && Number.isInteger(item.index) ? item.index : -1;
      const reason = typeof item.reason === 'string' && AGENT_RECONCILIATION_DROP_REASONS.includes(item.reason)
        ? item.reason
        : '';
      if (index < 0 || index >= originalCount || !reason) continue;
      if (keptIndexes.has(index)) continue;
      if (dropped.some((entry) => entry.index === index)) continue;
      dropped.push({ index, reason });
    }
  }
  return {
    ok: true,
    findings,
    sources,
    dropped,
    keptCount: keptIndexes.size,
    keptIndexes: [...keptIndexes].sort((a, b) => a - b),
    pickedUpCount,
  };
}

function countReconciliationDropReasons(
  dropped: readonly { reason: string }[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of dropped) counts[entry.reason] = (counts[entry.reason] ?? 0) + 1;
  return counts;
}

/**
 * One anchor group for the pair gate (D3): the conflicting
 * values of one (entity, canonical attribute) group, each with
 * its deterministic comparison key and its raw text. The group
 * also carries its entity and each value's recorded source
 * (file / location in the value table) — the material the
 * citation re-link and the canonical drop classification below
 * read (circuit-breaker design, adjudication 2026-11-29). The
 * anchor predicate itself reads only key / raw, unchanged.
 */
type AgentDataPairAnchorGroup = {
  entity: string;
  values: { key: string; raw: string; file: string; location: string }[];
};

function pairAnchorGroupFromCandidate(candidate: AgentDataValueMismatch): AgentDataPairAnchorGroup | null {
  const canonicalAttribute = canonicalAgentDataAttribute(candidate.attribute);
  const byKey = new Map<string, { raw: string; file: string; location: string }>();
  for (const entry of candidate.values) {
    const key = effectiveAgentDataValue(
      {
        entity: candidate.entity,
        attribute: candidate.attribute,
        value: entry.value,
        ...(entry.normalizedValue ? { normalizedValue: entry.normalizedValue } : {}),
        file: entry.file,
        location: entry.location,
      },
      canonicalAttribute,
    );
    if (!byKey.has(key)) byKey.set(key, { raw: entry.value, file: entry.file, location: entry.location });
  }
  if (byKey.size < 2) return null;
  return {
    entity: candidate.entity,
    values: [...byKey.entries()].map(([key, value]) => ({ key, raw: value.raw, file: value.file, location: value.location })),
  };
}

function buildPairAnchorGroups(bundle: {
  values: readonly AgentDataValue[];
  structure: AgentDataStructure;
  candidates: readonly AgentDataValueMismatch[];
}): {
  tableGroups: AgentDataPairAnchorGroup[];
  candidateGroups: (AgentDataPairAnchorGroup | null)[];
} {
  // The table's own groups, recomputed from the value table so a
  // bundle whose candidate list is stale or absent still anchors
  // against the table itself; the bundle's candidates anchor
  // additionally, aligned by index for candidate-built findings.
  const tableGroups = computeAgentDataValueMismatches(bundle.values, bundle.structure)
    .map((mismatch) => ({
      entity: mismatch.entity,
      values: mismatch.values.map((entry) => ({ key: entry.normalizedValue, raw: entry.value, file: entry.file, location: entry.location })),
    }));
  const candidateGroups = bundle.candidates.map((candidate) => pairAnchorGroupFromCandidate(candidate));
  return { tableGroups, candidateGroups };
}

/**
 * The deterministic key of one citation for the pair gate: the
 * typed value the citation quotes — the whole citation read as
 * a value, else the first date or amount token it carries, else
 * its funding composition. A citation quoting no typed value has
 * no key and can only match an anchor value verbatim.
 */
export function agentDataCitationPairKey(citation: string): string | undefined {
  const typed = normalizeAgentDataTypedValue(citation);
  if (typed !== undefined) return typed;
  const text = citation.normalize('NFKC');
  const ymd = /(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(text);
  if (ymd) {
    const iso = normalizeAgentDataValueText(`${ymd[1]}-${ymd[2]}-${ymd[3]}`);
    if (iso !== undefined) return iso;
  }
  const token = /[+-]?\d[\d,]*(?:\.\d+)?\s*[%％]?/.exec(text);
  if (token) {
    const key = normalizeAgentDataValueText(token[0]);
    if (key !== undefined) return key;
  }
  return canonicalAgentDataFundingKey(citation);
}

/** The anchor values one citation matches in a group: by its
 * deterministic key, or verbatim when the citation carries the
 * value's text but no typed reading (a name, a classification
 * phrase). Verbatim matching needs a value text of at least two
 * characters so a stray digit or mark cannot anchor a pair. */
function citationAnchorKeys(citation: string, group: AgentDataPairAnchorGroup): Set<string> {
  const matched = new Set<string>();
  const key = agentDataCitationPairKey(citation);
  const text = citation.normalize('NFKC').trim();
  for (const value of group.values) {
    if (key !== undefined && value.key === key) {
      matched.add(value.key);
      continue;
    }
    const raw = value.raw.normalize('NFKC').trim();
    if (raw.length >= 2 && text.includes(raw)) matched.add(value.key);
  }
  return matched;
}

/**
 * Whether a finding's two citations anchor to one group (案A,
 * gate diagnosis 2026-11-26): each citation must pull at least
 * one of the group's values, and together they must pull at
 * least two distinct values. The pre-fix predicate additionally
 * required the second citation to pull a value the first did
 * not — a difference-set test that structurally rejected the
 * production R1 finding, whose first citation quotes BOTH
 * amounts of the pair (a faithful, complete citation), leaving
 * no key the second citation could add. The requirement that
 * both cited values actually stand in the group is unchanged:
 * a citation pulling no group value (first empty) still never
 * anchors, and a pair is still two distinct values of one
 * group — only which citation carries which value is no longer
 * prescribed.
 */
function findingAnchoredToGroup(finding: AgentDataFinding, group: AgentDataPairAnchorGroup): boolean {
  const first = citationAnchorKeys(finding.evidence, group);
  if (first.size === 0) return false;
  const second = citationAnchorKeys(finding.evidenceB ?? '', group);
  if (second.size === 0) return false;
  const union = new Set([...first, ...second]);
  return union.size >= 2;
}

/**
 * The only two canonical reasons the deterministic publication
 * layer may finally drop a finding for (circuit-breaker design,
 * adjudication 2026-11-29): `identity_miss` — the finding's two
 * citations pull values of different entities, so the pair's
 * identity does not hold; `filter_miss` — the pair's formal
 * requirements (two resolvable, distinct citations) are not met
 * for any other reason. The model's own drop vocabulary stays
 * what it is (observability of its judgment); these codes govern
 * only the gate's final removals, whose observability reason
 * remains 'no-pair' alongside.
 */
export type AgentDataCanonicalDropReason = 'identity_miss' | 'filter_miss';

/** The entities one citation pulls values from, across groups. */
function citationPulledEntities(citation: string, groups: readonly AgentDataPairAnchorGroup[]): Set<string> {
  const entities = new Set<string>();
  if (!citation) return entities;
  for (const group of groups) {
    if (citationAnchorKeys(citation, group).size > 0) entities.add(group.entity);
  }
  return entities;
}

/**
 * Classifies one gate removal into the canonical two codes: the
 * pair is an identity miss when each citation demonstrably pulls
 * a value and the two value sets belong to disjoint entities —
 * positive evidence the sides are about different subjects.
 * Everything else (a citation resolving nowhere, both sides
 * pulling the same single value, a missing second citation the
 * re-link could not repair) is a filter miss.
 */
function classifyGateDrop(
  finding: AgentDataFinding,
  groups: readonly AgentDataPairAnchorGroup[],
): AgentDataCanonicalDropReason {
  const firstEntities = citationPulledEntities(finding.evidence, groups);
  const secondEntities = citationPulledEntities(finding.evidenceB ?? '', groups);
  if (firstEntities.size > 0 && secondEntities.size > 0) {
    const disjoint = [...firstEntities].every((entity) => !secondEntities.has(entity));
    if (disjoint) return 'identity_miss';
  }
  return 'filter_miss';
}

/**
 * The citation re-link (circuit-breaker design, adjudication
 * 2026-11-29): a citation the model FORGOT to attach — the
 * second citation absent or empty — is the code's repair job,
 * not a finding failure, while the value table itself records
 * the pair. When the present citation anchors to a group
 * holding at least two values, the missing side is re-linked
 * deterministically from that group's recorded entries: the
 * citation text is the value's own raw text and its file /
 * location are the table's recorded source for that exact
 * value. Nothing is invented — every filled field is copied
 * from the table — and the finding must still pass the
 * unchanged anchor predicate afterwards.
 *
 * The scope is omission only. A citation that is present but
 * quotes the wrong or the same value is a misquote, not an
 * omission: replacing it would rewrite what the finding claims
 * its evidence is, which is the gate's judgment to make, not
 * the re-link's. Such findings gate out exactly as before.
 * Returns the repaired finding, or null when no group can
 * repair it.
 */
function relinkFindingCitations(
  finding: AgentDataFinding,
  groups: readonly AgentDataPairAnchorGroup[],
): AgentDataFinding | null {
  const missingSecond = (finding.evidenceB ?? '').trim().length === 0;
  const missingFirst = finding.evidence.trim().length === 0;
  if (!missingSecond && !missingFirst) return null;
  if (missingSecond && missingFirst) return null;
  for (const group of groups) {
    const present = missingSecond ? finding.evidence : (finding.evidenceB ?? '');
    const anchoredKeys = citationAnchorKeys(present, group);
    if (anchoredKeys.size === 0) continue;
    // The partner value: one the present citation does not pull;
    // when the present citation already quotes both values of
    // the pair (a complete first citation), the partner is the
    // value whose recorded source differs from the finding's
    // own file / location.
    const partner = group.values.find((value) => !anchoredKeys.has(value.key))
      ?? group.values.find((value) => value.file !== finding.file || value.location !== finding.location);
    if (!partner) continue;
    const repaired: AgentDataFinding = missingSecond
      ? { ...finding, evidenceB: partner.raw, fileB: partner.file, locationB: partner.location }
      : { ...finding, evidence: partner.raw, file: partner.file, location: partner.location };
    if (findingAnchoredToGroup(repaired, group)) return repaired;
  }
  return null;
}

export type AgentDataPairGateResult = {
  findings: AgentDataFinding[];
  keptIndexes: number[];
  dropped: { index: number; reason: string; canonicalReason?: AgentDataCanonicalDropReason }[];
  pickedUpCount: number;
  /** Kept originals the gate removed, ascending (observability:
   * they join `dropped` with the reason 'no-pair'). */
  gatedOutKeptIndexes: number[];
  /** Findings the citation re-link repaired and the gate then
   * kept (circuit-breaker design): a missing citation is a
   * re-link job for the code, never a failure. */
  relinkedCount: number;
};

/**
 * The pair gate (function inspection 2026-11-25, D3): the
 * deterministic half of the reconciliation's publication
 * condition. A vetted finding publishes only when its pair
 * actually stands in the value table — one (entity, canonical
 * attribute) group holding the two conflicting values its two
 * citations quote. A candidate-built finding must anchor to the
 * very candidate it claims descent from; a kept original may
 * anchor to any table or candidate group. A finding that cannot
 * form such a pair — the production M&A mispair combined a
 * funding-source value with an unrelated status disclosure —
 * does not publish: kept originals move to the dropped list
 * with the reason 'no-pair' (the record the enforce decision
 * reads, D4), candidate-built ones simply do not count as
 * picked up. The model's semantic judgment (agreement scope,
 * boilerplate) is untouched; the gate removes only what the
 * table itself cannot support.
 */
export function applyAgentDataPairGate(
  parsed: Extract<AgentReconciliationParseResult, { ok: true }>,
  bundle: {
    values: readonly AgentDataValue[];
    structure: AgentDataStructure;
    candidates: readonly AgentDataValueMismatch[];
  },
): AgentDataPairGateResult {
  const { tableGroups, candidateGroups } = buildPairAnchorGroups(bundle);
  const allGroups: AgentDataPairAnchorGroup[] = [
    ...tableGroups,
    ...candidateGroups.filter((group): group is AgentDataPairAnchorGroup => group !== null),
  ];
  const findings: AgentDataFinding[] = [];
  const keptIndexes: number[] = [];
  const gatedOutKeptIndexes: number[] = [];
  const gateDropReasons = new Map<number, AgentDataCanonicalDropReason>();
  let pickedUpCount = 0;
  let relinkedCount = 0;
  parsed.findings.forEach((finding, position) => {
    const source = parsed.sources[position];
    let anchored = false;
    if (source?.kind === 'candidate') {
      const group = candidateGroups[source.index];
      anchored = group !== null && group !== undefined && findingAnchoredToGroup(finding, group);
    } else {
      anchored = tableGroups.some((group) => findingAnchoredToGroup(finding, group))
        || candidateGroups.some((group) => group !== null && findingAnchoredToGroup(finding, group));
    }
    let effective = finding;
    if (!anchored) {
      // Citation re-link before any drop (circuit-breaker
      // design): a citation the model forgot to attach is the
      // code's repair job, not a finding failure. The candidate
      // discipline is unchanged — a candidate-built finding may
      // only re-link within its own candidate's group.
      const relinkGroups = source?.kind === 'candidate'
        ? [candidateGroups[source.index]].filter((group): group is AgentDataPairAnchorGroup => group !== null && group !== undefined)
        : allGroups;
      const relinked = relinkFindingCitations(finding, relinkGroups);
      if (relinked) {
        effective = relinked;
        anchored = true;
        relinkedCount += 1;
      }
    }
    if (!anchored) {
      if (source?.kind === 'kept') {
        gatedOutKeptIndexes.push(source.index);
        gateDropReasons.set(source.index, classifyGateDrop(finding, allGroups));
      }
      return;
    }
    findings.push(effective);
    if (source?.kind === 'kept') keptIndexes.push(source.index);
    else if (source?.kind === 'candidate') pickedUpCount += 1;
  });
  const dropped: AgentDataPairGateResult['dropped'] = [...parsed.dropped];
  for (const index of gatedOutKeptIndexes) {
    const canonicalReason = gateDropReasons.get(index);
    const existingAt = dropped.findIndex((entry) => entry.index === index);
    if (existingAt >= 0) {
      if (canonicalReason) dropped[existingAt] = { ...dropped[existingAt], canonicalReason };
    } else {
      dropped.push({ index, reason: 'no-pair', ...(canonicalReason ? { canonicalReason } : {}) });
    }
  }
  keptIndexes.sort((a, b) => a - b);
  gatedOutKeptIndexes.sort((a, b) => a - b);
  return { findings, keptIndexes, dropped, pickedUpCount, gatedOutKeptIndexes, relinkedCount };
}

export type AgentDataCandidatePickupResult = {
  findings: AgentDataFinding[];
  pickedUpCount: number;
};

/**
 * Whether a surviving finding already states a candidate's
 * inconsistency: its two citations anchor to the candidate's
 * own group (案A's predicate) and the values they pull from
 * that group are exactly the candidate's normalized value set
 * — the same group and the same pair of values, nothing
 * looser. Anchoring alone does not suffice: a finding that
 * anchors to a wider group while pulling only some of its
 * values states a different (narrower) pair than the
 * candidate names.
 */
function findingCoversCandidateGroup(finding: AgentDataFinding, group: AgentDataPairAnchorGroup): boolean {
  if (!findingAnchoredToGroup(finding, group)) return false;
  const pulled = new Set([
    ...citationAnchorKeys(finding.evidence, group),
    ...citationAnchorKeys(finding.evidenceB ?? '', group),
  ]);
  if (pulled.size !== group.values.length) return false;
  return group.values.every((value) => pulled.has(value.key));
}

/**
 * The deterministic candidate pickup (案B, gate diagnosis
 * 2026-11-26): the layer behind the pair gate that ends the
 * pickup's single dependence on the reconciliation model's
 * output. A candidate the model was the only path to a finding
 * for — when the model built no finding from it, a perfectly
 * formed candidate died with the run under enforce. For every
 * candidate no surviving finding covers — coverage meaning a
 * surviving candidate-built finding descended from it, or a
 * surviving finding of any origin anchoring to its group with
 * exactly its value pair — this
 * synthesizes a finding from the candidate alone: its entity,
 * its attribute and its own two conflicting values with their
 * recorded sources — no new value, citation or claim of fact is
 * created. The synthesized finding must pass the same anchor
 * check against its own candidate's group that a candidate-
 * built model finding faces (案A's predicate), and it carries
 * the `origin: 'deterministic-candidate'` mark so the record
 * never confuses it with a model-written finding. The model's
 * own kept/dropped judgment is untouched, and fail-closed is
 * unchanged: when synthesis still leaves the judged list empty,
 * the caller fails exactly as before.
 */
/** Deterministic amount rendering for the correction lines:
 * thousands separators and two decimals, locale-independent. */
function formatAgentAmount(value: number): string {
  const [integer, fraction] = Math.abs(value).toFixed(2).split('.');
  const grouped = (integer ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value < 0 ? '-' : ''}${grouped}.${fraction ?? '00'}`;
}

/**
 * The correction candidate for an amount candidate (stage 3,
 * adjudication C): when the table's own figures decide which
 * side of a disagreement is right, the report says so with its
 * grounds instead of leaving both values symmetric. Two
 * independent grounds, either sufficient: the statement
 * distribution (one value is stated by the majority of the
 * documents, the other stands alone) and recomputation (a
 * share count and a per-share price recorded in the same table
 * multiply to exactly one side's amount). The arithmetic
 * difference between the pair is always stated for amounts.
 * Nothing is suggested when neither ground decides — an
 * undecided pair stays undecided, never dressed up.
 */
export function findingCorrectionLines(
  values: readonly AgentDataValue[],
  candidate: AgentDataValueMismatch,
  japanese: boolean,
  structure?: AgentDataStructure,
): { suggestedCorrection?: string; difference?: string } {
  if (candidate.attribute !== '金額' || candidate.values.length < 2) return {};
  const amounts = candidate.values
    .map((entry) => ({ raw: entry.value, num: Number(normalizeAgentDataTypedValue(entry.value) ?? '') }))
    .filter((entry) => Number.isFinite(entry.num));
  if (amounts.length < 2) return {};
  const first = amounts[0];
  const second = amounts[1];
  if (!first || !second || first.num === second.num) return {};
  const difference = japanese
    ? `金額の差は ${formatAgentAmount(Math.abs(first.num - second.num))} 元です。`
    : `Difference between the stated amounts: ${formatAgentAmount(Math.abs(first.num - second.num))}.`;
  // Ground 1: the statement distribution.
  const statements = candidateStatementList(values, candidate, structure);
  const counts = new Map<string, number>();
  for (const statement of statements) counts.set(statement.value, (counts.get(statement.value) ?? 0) + 1);
  let majority: { raw: string; count: number } | null = null;
  for (const amount of amounts) {
    const count = counts.get(amount.raw) ?? 0;
    if (count >= 2 && (majority === null || count > majority.count)) majority = { raw: amount.raw, count };
  }
  if (majority && amounts.some((amount) => amount.raw !== majority?.raw && (counts.get(amount.raw) ?? 0) < (majority?.count ?? 0))) {
    const total = statements.length;
    return {
      difference,
      suggestedCorrection: japanese
        ? `修正候補: ${majority.raw}（記録された記載 ${total} 件中 ${majority.count} 件がこの値を支持しています）`
        : `Suggested correction: ${majority.raw} (supported by ${majority.count} of the ${total} recorded statements).`,
    };
  }
  // Ground 2: recomputation from the table's own figures —
  // a recorded share count times a recorded per-share price.
  const shareCounts = values
    .filter((entry) => canonicalAgentDataAttributeAndScope(entry.attribute).canonicalAttribute === '株数')
    .map((entry) => Number(normalizeAgentDataTypedValue(entry.value) ?? ''))
    .filter((num) => Number.isFinite(num) && num > 0);
  const unitPrices: number[] = [];
  for (const entry of values) {
    const perShare = /([+-]?[\d,]+(?:\.\d+)?)\s*元\s*\/\s*股/.exec(entry.value);
    if (perShare) {
      const price = Number((perShare[1] ?? '').replace(/,/g, ''));
      if (Number.isFinite(price) && price > 0) unitPrices.push(price);
      continue;
    }
    if (/价格|単価|单价/.test(entry.attribute)) {
      const price = Number(normalizeAgentDataTypedValue(entry.value) ?? '');
      if (Number.isFinite(price) && price > 0) unitPrices.push(price);
    }
  }
  for (const count of shareCounts) {
    for (const price of unitPrices) {
      const product = count * price;
      const matches = amounts.filter((amount) => Math.abs(amount.num - product) <= 0.5);
      if (matches.length === 1 && amounts.length > 1) {
        const supported = matches[0];
        if (!supported) continue;
        return {
          difference,
          suggestedCorrection: japanese
            ? `修正候補: ${supported.raw}（検算による裏付け: ${formatAgentAmount(count)} 株 × ${formatAgentAmount(price)} 元/株 = ${formatAgentAmount(product)} 元）`
            : `Suggested correction: ${supported.raw} (supported by recomputation: ${formatAgentAmount(count)} shares × ${formatAgentAmount(price)} per share = ${formatAgentAmount(product)}).`,
        };
      }
    }
  }
  return { difference };
}

/** Format a summed percentage deterministically: at most two
 * decimals, no trailing zeros, no exponent. */
function formatAgentPercentSum(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/** The page token of a recorded location ("Page 4" → "4"), or
 * null when the location carries no page marker. */
function agentValuePageToken(location: string): string | null {
  const match = /(?:Page|ページ)\s*(\d+)/i.exec(location);
  return match ? (match[1] ?? null) : null;
}

/**
 * The ratio sum check (external evaluation stage 2, 2026-12-02;
 * page scoping added the same day after the first production
 * run of the check summed ratios across DIFFERENT holder groups
 * that share one basis label — a filing states several
 * partnerships' ratios under the same "partnership share" label,
 * and a whole-file sum mixed them into a meaningless 305%):
 * for a shareholding-ratio candidate, sum the ratios stated
 * TOGETHER with the candidate's own value — same file, same
 * basis, same page. A set of ratios of one whole must total
 * 100%; when one document's group totals 105% and the other's
 * totals 100%, that arithmetic — computed from the table alone —
 * corroborates which side is internally inconsistent.
 * Conservative by construction: it fires only when both files'
 * page groups hold at least two ratios AND the same number of
 * members (a group split across pages, or a page mixing groups,
 * breaks the equality and the check stays silent rather than
 * printing a wrong total), and the totals actually diverge
 * (or miss 100%).
 */
export function ratioSumCorroboration(
  values: readonly AgentDataValue[],
  candidate: AgentDataValueMismatch,
  fileA: string,
  fileB: string,
  japanese: boolean,
): string[] {
  if (candidate.attribute !== '比率・持分' || !fileA || !fileB || fileA === fileB) return [];
  const sumFor = (file: string): { total: number; counted: number } | null => {
    const own = values.find(
      (entry) => entry.entity === candidate.entity && entry.attribute === candidate.attribute && entry.file === file,
    );
    if (!own) return null;
    const page = agentValuePageToken(own.location);
    if (page === null) return null;
    let total = 0;
    let counted = 0;
    for (const entry of values) {
      if (entry.attribute !== candidate.attribute || entry.file !== file) continue;
      if ((entry.basis ?? undefined) !== (own.basis ?? undefined)) continue;
      if (agentValuePageToken(entry.location) !== page) continue;
      const match = /([+-]?[\d,]+(?:\.\d+)?)\s*[%％]/.exec(entry.value);
      if (!match) continue;
      const parsed = Number((match[1] ?? '').replace(/,/g, ''));
      if (!Number.isFinite(parsed)) continue;
      total += parsed;
      counted += 1;
    }
    return counted >= 2 ? { total, counted } : null;
  };
  const groupA = sumFor(fileA);
  const groupB = sumFor(fileB);
  if (groupA === null || groupB === null) return [];
  if (groupA.counted !== groupB.counted) return [];
  const sumA = groupA.total;
  const sumB = groupB.total;
  if (Math.abs(sumA - 100) <= 0.5 && Math.abs(sumB - 100) <= 0.5 && Math.abs(sumA - sumB) <= 0.5) return [];
  return [
    japanese
      ? `合計チェック：引用した値と同じページに同じ分母で記載された比率の合計は、${fileA} で ${formatAgentPercentSum(sumA)}%、${fileB} で ${formatAgentPercentSum(sumB)}% です。`
      : `Sum check: the ratios stated together (same page, same basis) total ${formatAgentPercentSum(sumA)}% in ${fileA} and ${formatAgentPercentSum(sumB)}% in ${fileB}.`,
  ];
}

/** One ratio group whose stated shares of one whole do not
 * total 100% (stage 3, adjudication B): the anomaly is the
 * table's own arithmetic, independent of any pair disagreement
 * inside it. */
export type AgentRatioGroupSumAnomaly = {
  entities: string[];
  file: string;
  location: string;
  total: number;
  reference: { file: string; location: string; total: number };
  /** DR-G26: each member carries the program-sliced sentence
   * its ratio stands in when the value table recorded one, so
   * the finding's Evidence can quote every constituent ratio
   * in its own words, not only the sum formula. */
  members: { entity: string; value: string; location: string; context?: string }[];
  /** The reference side's own members (M&A-1, stage 3
   * re-rerun): the ratios the reference total is computed
   * from, in the same entity order as `members`. A computed
   * total without its constituents is not audit evidence — the
   * report must show both sides' original ratios, not only
   * the totals. */
  referenceMembers: { entity: string; value: string; location: string; context?: string }[];
};

/**
 * The in-table ratio group-sum check (stage 3, adjudication
 * B — a separate check from the stage-2 pair corroboration):
 * group the table's ratio values by (file, page); a holder
 * group is an entity set one page states together. The same
 * set summed on two pages must agree, and shares of one whole
 * must total 100%: when one page's total for the set sits
 * within tolerance of 100% and another page's total for the
 * SAME set falls outside it, the outside page's table is
 * internally inconsistent — reported as its own finding. A
 * page holding several groups is partitioned by the reference
 * sets other pages state (largest first, each entity claimed
 * once per page), so two groups sharing a page and a basis
 * label are never summed together — the failure mode that
 * produced the 305% misprint. Groups no second page states
 * stay silent: a partial table cannot be told from a complete
 * one deterministically.
 */
export function computeAgentRatioGroupSumAnomalies(
  values: readonly AgentDataValue[],
  structure: AgentDataStructure,
): AgentRatioGroupSumAnomaly[] {
  type Cell = { entity: string; raw: string; num: number; context?: string };
  const pages = new Map<string, { file: string; location: string; cells: Map<string, Cell> }>();
  for (const entry of values) {
    const { canonicalAttribute } = canonicalAgentDataAttributeAndScope(entry.attribute);
    if (canonicalAttribute !== '比率・持分') continue;
    const entity = resolveAgentDataEntity(entry.entity, structure);
    if (!entity) continue;
    const match = /([+-]?[\d,]+(?:\.\d+)?)\s*[%％]/.exec(entry.value);
    if (!match) continue;
    const num = Number((match[1] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(num)) continue;
    const key = `${entry.file}\u0001${entry.location}`;
    let page = pages.get(key);
    if (!page) {
      page = { file: entry.file, location: entry.location, cells: new Map() };
      pages.set(key, page);
    }
    // DR-G26: first-seen wins, as for the raw value — the
    // program-sliced sentence the ratio stands in, so the
    // finding can quote each constituent ratio's own sentence.
    if (!page.cells.has(entity)) page.cells.set(entity, { entity, raw: entry.value, num, ...(entry.context ? { context: entry.context } : {}) });
  }
  const pageList = [...pages.values()];
  const referenceSets = new Map<string, string[]>();
  for (const page of pageList) {
    if (page.cells.size < 2) continue;
    const set = [...page.cells.keys()].sort();
    referenceSets.set(set.join('\u0001'), set);
  }
  const anomalies: AgentRatioGroupSumAnomaly[] = [];
  const claimed = new Set<string>();
  const orderedReferences = [...referenceSets.values()].sort((a, b) => b.length - a.length);
  for (const reference of orderedReferences) {
    const sums = pageList
      .filter((page) => reference.every((entity) => page.cells.has(entity)))
      .map((page) => ({
        page,
        total: reference.reduce((acc, entity) => acc + (page.cells.get(entity)?.num ?? 0), 0),
      }));
    if (sums.length < 2) continue;
    const inTolerance = sums.filter((entry) => Math.abs(entry.total - 100) <= 0.5);
    if (inTolerance.length === 0) continue;
    for (const entry of sums) {
      if (Math.abs(entry.total - 100) <= 0.5) continue;
      const claimKey = (entity: string) => `${entry.page.file}\u0001${entry.page.location}\u0001${entity}`;
      if (reference.some((entity) => claimed.has(claimKey(entity)))) continue;
      reference.forEach((entity) => claimed.add(claimKey(entity)));
      const referencePage = inTolerance[0]?.page;
      anomalies.push({
        entities: reference,
        file: entry.page.file,
        location: entry.page.location,
        total: entry.total,
        reference: {
          file: referencePage?.file ?? '',
          location: referencePage?.location ?? '',
          total: inTolerance[0]?.total ?? 100,
        },
        members: reference.map((entity) => ({
          entity,
          value: entry.page.cells.get(entity)?.raw ?? '',
          location: entry.page.location,
          ...(entry.page.cells.get(entity)?.context ? { context: entry.page.cells.get(entity)?.context } : {}),
        })),
        referenceMembers: reference.map((entity) => ({
          entity,
          value: referencePage?.cells.get(entity)?.raw ?? '',
          location: referencePage?.location ?? '',
          ...(referencePage?.cells.get(entity)?.context ? { context: referencePage?.cells.get(entity)?.context } : {}),
        })),
      });
    }
  }
  return anomalies;
}

/**
 * The full statement list for a candidate (external evaluation
 * stage 2 follow-up, 2026-12-02): the candidate object itself
 * may carry only the pair it was formed from — the first
 * production run of the stage-2 report showed the amount
 * candidate holding just the announcement's two statements
 * while the value TABLE recorded the same value in two further
 * documents, and the distribution block that proves which value
 * is isolated never rendered. The list is therefore rebuilt
 * from the table: every entry for the candidate's entity (exact
 * match, or containment after whitespace normalization, for the
 * name variants filings use) and attribute, deduplicated and
 * deterministically ordered. The candidate's own entries are
 * the fallback when the table yields no more.
 */
export function candidateStatementList(
  values: readonly AgentDataValue[],
  candidate: AgentDataValueMismatch,
  structure?: AgentDataStructure,
): { value: string; file: string; location: string }[] {
  const sameEntity = (entity: string): boolean => {
    if (structure) {
      // DR-G26: the table's entity resolution (the short names
      // filings use) is the same authority the grouping uses —
      // a candidate whose entity is the full name must see the
      // statements recorded under its short name, and vice
      // versa. "物美集团" is a short name for "物美科技集团有限公司"
      // but is not its substring, so the old containment check
      // dropped the member statements and the renderer showed
      // only the total's. The structure-less fallback keeps the
      // previous behavior for callers with no structure.
      const resolved = resolveAgentDataEntity(entity, structure);
      const resolvedCandidate = resolveAgentDataEntity(candidate.entity, structure);
      if (resolved && resolvedCandidate) return resolved === resolvedCandidate;
    }
    if (entity === candidate.entity) return true;
    const a = entity.replace(/\s+/g, '');
    const b = candidate.entity.replace(/\s+/g, '');
    return a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));
  };
  const seen = new Set<string>();
  const fromTable: { value: string; file: string; location: string }[] = [];
  for (const entry of values) {
    if (entry.attribute !== candidate.attribute || !sameEntity(entry.entity)) continue;
    const key = `${entry.value}|${entry.file}|${entry.location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fromTable.push({ value: entry.value, file: entry.file, location: entry.location });
  }
  fromTable.sort((x, y) => (x.file === y.file
    ? (x.location === y.location ? (x.value < y.value ? -1 : 1) : (x.location < y.location ? -1 : 1))
    : (x.file < y.file ? -1 : 1)));
  if (fromTable.length > 2) return fromTable.slice(0, 12);
  const seenCandidate = new Set<string>();
  const fromCandidate = candidate.values.flatMap((entry) => {
    const key = `${entry.value}|${entry.file}|${entry.location}`;
    if (seenCandidate.has(key)) return [];
    seenCandidate.add(key);
    return [{ value: entry.value, file: entry.file, location: entry.location }];
  });
  return fromCandidate.length > fromTable.length ? fromCandidate : fromTable;
}

/**
 * Attach the report-context fields to the reconciler's judged
 * findings (external evaluation stage 2, 2026-12-02): a kept
 * finding that covers a value-table candidate inherits the
 * candidate's attribute (hence its impact category), the group's
 * full statement list when the group holds more than the cited
 * pair, and the deterministic corroboration the table supports;
 * every finding whose citation is exactly a recorded value
 * inherits that value's program-sliced sentence context.
 * Deterministic candidates arrive already attached from their
 * synthesis and are passed through untouched. Nothing is
 * attached on a guess: no candidate coverage, no attribute; no
 * verbatim value match, no context.
 */
export function attachFindingReportContext(
  findings: readonly AgentDataFinding[],
  bundle: {
    values: readonly AgentDataValue[];
    structure: AgentDataStructure;
    candidates: readonly AgentDataValueMismatch[];
  },
  japanese: boolean,
): AgentDataFinding[] {
  const { candidateGroups } = buildPairAnchorGroups(bundle);
  const contextOf = (file: string, value: string): string | undefined =>
    bundle.values.find((entry) => entry.file === file && entry.value === value && entry.context)?.context;
  return findings.map((finding) => {
    if (finding.origin === 'deterministic-candidate') return finding;
    const patch: Partial<AgentDataFinding> = {};
    // Result classification (stage 3): a judged finding the
    // deterministic candidates anchor is confirmed; one no
    // candidate covers stays a finding requiring confirmation.
    patch.classification = 'needs-confirmation';
    for (let index = 0; index < bundle.candidates.length; index += 1) {
      const group = candidateGroups[index];
      const candidate = bundle.candidates[index];
      if (!group || !candidate) continue;
      if (!findingCoversCandidateGroup(finding, group)) continue;
      patch.attribute = candidate.attribute;
      patch.classification = 'confirmed';
      const statements = candidateStatementList(bundle.values, candidate, bundle.structure);
      if (statements.length > 2) patch.statements = statements;
      const corroboration = ratioSumCorroboration(
        bundle.values,
        candidate,
        finding.file,
        finding.fileB ?? '',
        japanese,
      );
      if (corroboration.length > 0) patch.corroboration = corroboration;
      const correction = findingCorrectionLines(bundle.values, candidate, japanese, bundle.structure);
      if (correction.suggestedCorrection) patch.suggestedCorrection = correction.suggestedCorrection;
      if (correction.difference) patch.difference = correction.difference;
      break;
    }
    if (!finding.context) {
      const context = contextOf(finding.file, finding.evidence);
      if (context && context !== finding.evidence) patch.context = context;
    }
    if (finding.evidenceB && !finding.contextB) {
      const contextB = contextOf(finding.fileB ?? '', finding.evidenceB);
      if (contextB && contextB !== finding.evidenceB) patch.contextB = contextB;
    }
    return Object.keys(patch).length > 0 ? { ...finding, ...patch } : finding;
  });
}

const NARRATIVE_TOPIC_LABELS: Record<AgentNarrativeTopicKey, { en: string; ja: string; attribute: string }> = {
  parties: { en: 'Parties and their roles', ja: '当事者と役割', attribute: '当事者' },
  purpose: { en: 'Transaction purpose', ja: '取引目的', attribute: '取引目的' },
  funding: { en: 'Funding sources', ja: '資金源泉', attribute: '資金源泉' },
  payment: { en: 'Payment terms', ja: '支払条件', attribute: '支払条件' },
  rights: { en: 'Rights and obligations', ja: '権利義務', attribute: '権利義務' },
  timing: { en: 'Transaction timing', ja: '取引時期', attribute: '日付' },
};

type NarrativeSentence = { file: string; location: string; text: string };

/** The set's texts split into page-tagged segments (the
 * documents carry `=== Page N ===` markers, the same pages
 * the value table's locations name). */
function narrativePageSegments(text: string): { page: number; text: string }[] {
  const segments: { page: number; text: string }[] = [];
  let page = 1;
  let buffer: string[] = [];
  const flush = (): void => {
    if (buffer.length > 0) {
      segments.push({ page, text: buffer.join('') });
      buffer = [];
    }
  };
  for (const line of text.split('\n')) {
    const pageMatch = /^===\s*Page\s+(\d+)\s*===$/.exec(line.trim());
    if (pageMatch) {
      flush();
      page = Number(pageMatch[1]);
      continue;
    }
    buffer.push(line.trim());
  }
  flush();
  return segments;
}

/** The documents' sentences, each with the page it stands on.
 * Lines within a page are joined before splitting (the source
 * texts wrap mid-sentence), and a sentence shorter than a
 * clause is not a statement. */
function splitNarrativeSentences(files: readonly { name: string; text: string }[]): NarrativeSentence[] {
  const sentences: NarrativeSentence[] = [];
  for (const file of files) {
    for (const segment of narrativePageSegments(file.text)) {
      const parts = segment.text.split(/([。；！？])/);
      for (let index = 0; index < parts.length; index += 2) {
        const text = `${parts[index] ?? ''}${parts[index + 1] ?? ''}`.replace(/\s+/g, ' ').trim();
        if (text.length >= 6) sentences.push({ file: file.name, location: `Page ${segment.page}`, text });
      }
    }
  }
  return sentences;
}

/** The options a document's checkbox lines mark as chosen
 * (√): in these disclosure forms the checked option IS the
 * statement (√自有资金 states the funding source), and the
 * unchecked alternatives standing next to it must not be read
 * as stated. */
function narrativeCheckedOptions(files: readonly { name: string; text: string }[]): { file: string; location: string; option: string }[] {
  const options: { file: string; location: string; option: string }[] = [];
  for (const file of files) {
    let page = 1;
    for (const line of file.text.split('\n')) {
      const pageMatch = /^===\s*Page\s+(\d+)\s*===$/.exec(line.trim());
      if (pageMatch) {
        page = Number(pageMatch[1]);
        continue;
      }
      if (!line.includes('√')) continue;
      for (const part of line.split('√').slice(1)) {
        const option = (part.split('□')[0] ?? '').replace(/\s+/g, ' ').trim();
        if (option.length >= 2 && option.length <= 20) {
          options.push({ file: file.name, location: `Page ${page}`, option });
        }
      }
    }
  }
  return options;
}

const FUNDING_TOKEN_PATTERNS: readonly { token: string; labelEn: string; labelJa: string; pattern: RegExp }[] = [
  { token: 'own-funds', labelEn: 'own funds (自有资金)', labelJa: '自己資金（自有资金）', pattern: /自有资金/ },
  { token: 'borrowing', labelEn: 'borrowing (借款)', labelJa: '借入（借款）', pattern: /借款|银行贷款/ },
  { token: 'self-raised', labelEn: 'self-raised funds (自筹资金)', labelJa: '自ら調達した資金（自筹资金）', pattern: /自筹/ },
  { token: 'raised', labelEn: 'raised funds (募集资金)', labelJa: '募集資金（募集资金）', pattern: /募集资金/ },
];

function fundingTokensOf(text: string): string[] {
  return FUNDING_TOKEN_PATTERNS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.token);
}

function fundingTokenLabel(token: string, japanese: boolean): string {
  const entry = FUNDING_TOKEN_PATTERNS.find((candidate) => candidate.token === token);
  return entry ? (japanese ? entry.labelJa : entry.labelEn) : token;
}

/**
 * The deterministic narrative cross-check (stage 3 round 3,
 * DR-G25): the value cross-check compares what the analyzer
 * extracted as values; this pass compares what the documents
 * STATE in prose, on the six topics the re-evaluation named.
 * Per topic it extracts only facts a deterministic reading can
 * align across documents — funding-source tokens, payment
 * modes and clause-anchored deadlines, signing dates,
 * transferor→transferee pairs — and renders one of four
 * outcomes: inconsistent (the aligned facts conflict; a
 * finding is synthesized from the two verbatim sentences),
 * consistent (the aligned facts agree), needs-confirmation
 * (the topic is stated in prose in several documents but no
 * alignable fact settles it — recorded, never asserted either
 * way), or not-comparable (stated in fewer than two
 * documents). Prose-only topics (purpose, rights and
 * obligations) can therefore never produce a finding: free
 * prose that differs in wording is not proof of a conflict,
 * and this pass does not fabricate one.
 */
export function computeAgentNarrativeCrossCheck(
  files: readonly { name: string; text: string }[],
  japanese: boolean,
): { outcomes: AgentNarrativeTopicOutcome[]; findings: AgentDataFinding[] } {
  const sentences = splitNarrativeSentences(files);
  const checked = narrativeCheckedOptions(files);
  const outcomes: AgentNarrativeTopicOutcome[] = [];
  const findings: AgentDataFinding[] = [];
  const citeText = (sentence: NarrativeSentence): string =>
    (sentence.text.length > 160 ? `${sentence.text.slice(0, 160)}…` : sentence.text);
  const makeFinding = (
    topic: AgentNarrativeTopicKey,
    a: NarrativeSentence,
    b: NarrativeSentence,
    claimEn: string,
    claimJa: string,
    explanationEn: string,
    explanationJa: string,
  ): void => {
    findings.push({
      claim: japanese ? claimJa : claimEn,
      explanation: japanese ? explanationJa : explanationEn,
      evidence: citeText(a),
      file: a.file,
      location: a.location,
      evidenceB: citeText(b),
      fileB: b.file,
      locationB: b.location,
      severity: 'medium',
      attribute: NARRATIVE_TOPIC_LABELS[topic].attribute,
      origin: 'deterministic-narrative',
      classification: 'confirmed',
    });
  };
  const notComparable = (topic: AgentNarrativeTopicKey, filesStated: string[], detail: string, detailJa: string): void => {
    outcomes.push({ topic, outcome: 'not-comparable', files: filesStated, detail, detailJa });
  };

  // ---- Funding sources ----
  {
    // Funding is stated PER DISCLOSER: one buyer's borrowing
    // and another buyer's own funds are both true at once, so
    // statements are only ever compared when they share a
    // subject — the same document (a document contradicting
    // itself), or the same discloser named in the statement
    // itself (a defined short name, 以下简称"X"). Statements
    // that name no alignable subject are recorded as requiring
    // confirmation when their compositions differ, never as an
    // inconsistency: the value cross-check, which groups by
    // discloser, is the layer that settles those.
    const subjectNames = new Set<string>();
    for (const file of files) {
      for (const match of file.text.matchAll(/以下简称[“"]([^”"]+)[”"]/g)) {
        if (match[1]) subjectNames.add(match[1]);
      }
    }
    type FundingStatement = { file: string; tokens: Set<string>; cite: NarrativeSentence; subject: string | null };
    const statements: FundingStatement[] = [];
    const perFileTokens = new Map<string, Set<string>>();
    const collect = (file: string, tokens: string[], citation: NarrativeSentence): void => {
      if (tokens.length === 0) return;
      const subject = [...subjectNames].find((name) => citation.text.includes(name)) ?? null;
      statements.push({ file, tokens: new Set(tokens), cite: citation, subject });
      let set = perFileTokens.get(file);
      if (!set) {
        set = new Set();
        perFileTokens.set(file, set);
      }
      for (const token of tokens) set.add(token);
    };
    for (const sentence of sentences) {
      if (!sentence.text.includes('资金来源') && !sentence.text.includes('资金的来源')) continue;
      // A form block (√/□) is read through its checked options
      // below; scanning the whole block would credit the file
      // with the options it did NOT choose.
      if (sentence.text.includes('√') || sentence.text.includes('□')) continue;
      collect(sentence.file, fundingTokensOf(sentence.text), sentence);
    }
    for (const option of checked) {
      collect(option.file, fundingTokensOf(option.option), { file: option.file, location: option.location, text: `√${option.option}` });
    }
    const filesWith = [...perFileTokens.keys()];
    let settled = false;
    // (a) A document contradicting itself: own funds only in
    // one statement, borrowing in another.
    for (const [file, tokens] of perFileTokens) {
      if (!tokens.has('own-funds') || !tokens.has('borrowing')) continue;
      const ownCite = statements.find((statement) => statement.file === file && statement.tokens.size === 1 && statement.tokens.has('own-funds'))?.cite
        ?? statements.find((statement) => statement.file === file && statement.tokens.has('own-funds'))?.cite;
      const borrowingCite = statements.find((statement) => statement.file === file && statement.tokens.has('borrowing'))?.cite;
      if (ownCite && borrowingCite) {
        outcomes.push({
          topic: 'funding', outcome: 'inconsistent', files: filesWith,
          detail: `inconsistent — ${file} states own funds only in one place and borrowing as a funding source in another`,
          detailJa: `矛盾 — ${file} の中で、自己資金のみとする記載と借入を資金源泉とする記載が両立しません`,
        });
        makeFinding('funding', ownCite, borrowingCite,
          `Inconsistent funding-source statements within ${file}: own funds only in one statement, borrowing in another`,
          `資金源泉の記載が一致しません（${file} 内）：自己資金のみとする記載と、借入を資金源泉とする記載があります`,
          `Detected by the deterministic narrative cross-check: ${file} (${ownCite.location}) states the funding source as own funds only, while the same document (${borrowingCite.location}) states that the funds come (in part) from borrowing. A funding source that is exclusively own funds cannot also come from borrowing.`,
          `決定的な文章照合で検出されました。${file}（${ownCite.location}）は資金源泉を自己資金のみとしていますが、同じ文書（${borrowingCite.location}）は資金の一部が借入によるとしています。自己資金のみという記載と借入による調達は両立しません。`);
        settled = true;
        break;
      }
    }
    // (b) Two documents, same named subject: own funds only
    // versus borrowing.
    if (!settled) {
      const bySubject = new Map<string, FundingStatement[]>();
      for (const statement of statements) {
        if (!statement.subject) continue;
        const list = bySubject.get(statement.subject) ?? [];
        list.push(statement);
        bySubject.set(statement.subject, list);
      }
      for (const [subject, list] of bySubject) {
        const ownOnly = list.filter((statement) => statement.tokens.size === 1 && statement.tokens.has('own-funds'));
        const borrowing = list.filter((statement) => statement.tokens.has('borrowing'));
        const a = ownOnly.find((statement) => borrowing.some((other) => other.file !== statement.file));
        const b = a ? borrowing.find((other) => other.file !== a.file) : undefined;
        if (a && b) {
          outcomes.push({
            topic: 'funding', outcome: 'inconsistent', files: filesWith,
            detail: `inconsistent — for ${subject}, ${a.file} states own funds only, while ${b.file} states borrowing as a funding source`,
            detailJa: `矛盾 — ${subject} について、${a.file} は自己資金のみと記載し、${b.file} は資金源泉に借入を記載しています`,
          });
          makeFinding('funding', a.cite, b.cite,
            `Inconsistent funding-source statements for ${subject}: ${a.file} states own funds only, while ${b.file} states borrowing`,
            `資金源泉の記載が一致しません（${subject}）：${a.file} は自己資金のみとし、${b.file} は借入を資金源泉としています`,
            `Detected by the deterministic narrative cross-check: for ${subject}, ${a.file} (${a.cite.location}) states the funding source as own funds only, while ${b.file} (${b.cite.location}) states that the funds come (in part) from borrowing. A funding source that is exclusively own funds cannot also come from borrowing.`,
            `決定的な文章照合で検出されました。${subject} について、${a.file}（${a.cite.location}）は資金源泉を自己資金のみとしていますが、${b.file}（${b.cite.location}）は資金の一部が借入によるとしています。自己資金のみという記載と借入による調達は両立しません。`);
          settled = true;
          break;
        }
      }
    }
    if (!settled) {
      if (filesWith.length < 2) {
        notComparable('funding', filesWith,
          `a funding source is stated as a comparable fact in ${filesWith.length} document(s) only, so there is nothing to cross-check`,
          `資金源泉が比較可能な事実として記載されているのは${filesWith.length}文書のみで、照合する対象がありません`);
      } else {
        const signatures = new Set([...perFileTokens.values()].map((tokens) => [...tokens].sort().join('+')));
        if (signatures.size === 1) {
          const anyTokens = [...(perFileTokens.get(filesWith[0] ?? '') ?? [])];
          outcomes.push({
            topic: 'funding', outcome: 'consistent', files: filesWith,
            detail: `consistent — every document states the same funding composition (${anyTokens.map((token) => fundingTokenLabel(token, false)).join(', ')})`,
            detailJa: `一致 — 全ての文書が同じ資金構成（${anyTokens.map((token) => fundingTokenLabel(token, true)).join('、')}）を記載しています`,
          });
        } else {
          outcomes.push({
            topic: 'funding', outcome: 'needs-confirmation', files: filesWith,
            detail: 'funding is stated per discloser and the compositions differ across the documents, but the statements do not name a common subject a deterministic reading can align, so whether they conflict cannot be settled at the narrative layer',
            detailJa: '資金源泉は開示者ごとに記載され構成が文書間で異なりますが、決定的に対応づけられる共通の主体が記載に無く、文章の層では矛盾かどうかを確定できません',
          });
        }
      }
    }
  }

  // ---- Payment terms ----
  {
    const modeByFile = new Map<string, { modes: Set<string>; cite: NarrativeSentence }>();
    const daysByFile = new Map<string, Map<string, { days: number; cite: NarrativeSentence }>>();
    const filesWithPayment = new Set<string>();
    const ANCHORS: readonly { key: string; pattern: RegExp; labelEn: string; labelJa: string }[] = [
      { key: 'after-compliance-confirmation', pattern: /合规确认后/, labelEn: 'after the exchange compliance confirmation', labelJa: '取引所の合规確認後' },
      { key: 'after-first-instalment', pattern: /首期付款后|收到首期|首期款项后/, labelEn: 'after the first instalment', labelJa: '首期付款後' },
      { key: 'after-transfer', pattern: /完成过户|过户登记确认书/, labelEn: 'after the share transfer registration', labelJa: '株式の過戸登記後' },
      { key: 'after-second-instalment', pattern: /二期款项|二期付款/, labelEn: 'after the second instalment', labelJa: '二期付款後' },
    ];
    const noteMode = (file: string, mode: string, citation: NarrativeSentence): void => {
      let entry = modeByFile.get(file);
      if (!entry) {
        entry = { modes: new Set(), cite: citation };
        modeByFile.set(file, entry);
      }
      entry.modes.add(mode);
    };
    for (const sentence of sentences) {
      if (!/支付|付款/.test(sentence.text)) continue;
      filesWithPayment.add(sentence.file);
      if (sentence.text.includes('分期')) noteMode(sentence.file, 'installments', sentence);
      if (sentence.text.includes('一次性')) noteMode(sentence.file, 'lump-sum', sentence);
      const dayMatches = [...sentence.text.matchAll(/(\d+)\s*个工作日/g)];
      if (dayMatches.length === 1) {
        const anchor = ANCHORS.find((entry) => entry.pattern.test(sentence.text));
        const days = Number(dayMatches[0]?.[1]);
        if (anchor && Number.isFinite(days)) {
          let perAnchor = daysByFile.get(sentence.file);
          if (!perAnchor) {
            perAnchor = new Map();
            daysByFile.set(sentence.file, perAnchor);
          }
          if (!perAnchor.has(anchor.key)) perAnchor.set(anchor.key, { days, cite: sentence });
        }
      }
    }
    for (const option of checked) {
      const citation: NarrativeSentence = { file: option.file, location: option.location, text: `√${option.option}` };
      if (option.option.includes('分期')) noteMode(option.file, 'installments', citation);
      if (option.option.includes('一次性')) noteMode(option.file, 'lump-sum', citation);
      if (option.option.includes('分期') || option.option.includes('一次性')) filesWithPayment.add(option.file);
    }
    if (filesWithPayment.size < 2) {
      notComparable('payment', [...filesWithPayment],
        `payment terms are stated in ${filesWithPayment.size} document(s) only, so there is nothing to cross-check`,
        `支払条件が記載されているのは${filesWithPayment.size}文書のみで、照合する対象がありません`);
    } else {
      let settled: AgentNarrativeTopicOutcome | null = null;
      const instalmentOnly = [...modeByFile.entries()].filter(([, entry]) => entry.modes.size === 1 && entry.modes.has('installments'));
      const lumpSumOnly = [...modeByFile.entries()].filter(([, entry]) => entry.modes.size === 1 && entry.modes.has('lump-sum'));
      const modeA = instalmentOnly[0];
      const modeB = lumpSumOnly[0];
      if (modeA && modeB) {
        const a = modeA[1].cite;
        const b = modeB[1].cite;
        settled = {
          topic: 'payment', outcome: 'inconsistent', files: [...filesWithPayment],
          detail: `inconsistent — ${modeA[0]} states payment in instalments, while ${modeB[0]} states a lump-sum payment`,
          detailJa: `矛盾 — ${modeA[0]} は分期付款、${modeB[0]} は一次性付款と記載しています`,
        };
        makeFinding('payment', a, b,
          `Inconsistent payment terms: ${a.file} states payment in instalments, while ${b.file} states a lump-sum payment`,
          `支払条件の記載が一致しません：${a.file} は分期付款、${b.file} は一次性付款としています`,
          `Detected by the deterministic narrative cross-check: ${a.file} (${a.location}) states the price is paid in instalments, while ${b.file} (${b.location}) states it is paid in one lump sum. The same price cannot be payable both ways.`,
          `決定的な文章照合で検出されました。${a.file}（${a.location}）は分期付款、${b.file}（${b.location}）は一次性付款としており、同じ代金の支払方法が両立しません。`);
      }
      if (!settled) {
        for (const anchor of ANCHORS) {
          const stated = [...daysByFile.entries()]
            .map(([file, perAnchor]) => ({ file, entry: perAnchor.get(anchor.key) }))
            .filter((item) => item.entry !== undefined);
          const first = stated[0];
          const differing = stated.find((item) => item.entry && first?.entry && item.entry.days !== first.entry.days);
          if (first?.entry && differing?.entry) {
            const a = first.entry.cite;
            const b = differing.entry.cite;
            settled = {
              topic: 'payment', outcome: 'inconsistent', files: [...filesWithPayment],
              detail: `inconsistent — the deadline ${anchor.labelEn} is ${first.entry.days} working days in ${first.file} but ${differing.entry.days} working days in ${differing.file}`,
              detailJa: `矛盾 — ${anchor.labelJa}の期限が ${first.file} では${first.entry.days}営業日、${differing.file} では${differing.entry.days}営業日です`,
            };
            makeFinding('payment', a, b,
              `Inconsistent payment deadlines ${anchor.labelEn}: ${first.entry.days} working days in ${a.file} versus ${differing.entry.days} working days in ${b.file}`,
              `支払期限の記載が一致しません（${anchor.labelJa}）：${a.file} は${first.entry.days}営業日、${b.file} は${differing.entry.days}営業日です`,
              `Detected by the deterministic narrative cross-check: the deadline ${anchor.labelEn} is stated as ${first.entry.days} working days in ${a.file} (${a.location}) and as ${differing.entry.days} working days in ${b.file} (${b.location}).`,
              `決定的な文章照合で検出されました。${anchor.labelJa}の期限は ${a.file}（${a.location}）で${first.entry.days}営業日、${b.file}（${b.location}）で${differing.entry.days}営業日とされています。`);
            break;
          }
        }
      }
      if (!settled) {
        // Consistent when at least one comparable fact is
        // shared by two or more documents and agrees: a shared
        // anchored deadline, or a payment mode stated the same
        // way in two or more documents.
        let sharedFact: string | null = null;
        let sharedFactJa: string | null = null;
        for (const anchor of ANCHORS) {
          const stated = [...daysByFile.values()].map((perAnchor) => perAnchor.get(anchor.key)).filter((entry) => entry !== undefined);
          if (stated.length >= 2 && new Set(stated.map((entry) => entry.days)).size === 1) {
            sharedFact = `the deadline ${anchor.labelEn} is ${stated[0]?.days} working days in every document that states it`;
            sharedFactJa = `${anchor.labelJa}の期限は、記載のある全ての文書で${stated[0]?.days}営業日です`;
            break;
          }
        }
        if (!sharedFact) {
          const modeFiles = new Map<string, number>();
          for (const entry of modeByFile.values()) {
            for (const mode of entry.modes) modeFiles.set(mode, (modeFiles.get(mode) ?? 0) + 1);
          }
          if ([...modeFiles.values()].some((count) => count >= 2)) {
            sharedFact = 'the payment mode is stated the same way in two or more documents';
            sharedFactJa = '支払方法は2文書以上で同じ記載です';
          }
        }
        if (sharedFact && sharedFactJa) {
          settled = {
            topic: 'payment', outcome: 'consistent', files: [...filesWithPayment],
            detail: `consistent — ${sharedFact}, and no stated deadline or mode conflicts`,
            detailJa: `一致 — ${sharedFactJa}。期限・支払方法に矛盾する記載はありません`,
          };
        }
      }
      outcomes.push(settled ?? {
        topic: 'payment', outcome: 'needs-confirmation', files: [...filesWithPayment],
        detail: 'payment is described in two or more documents, but no deadline or mode could be aligned deterministically across them',
        detailJa: '支払については2文書以上に記載がありますが、期限・方法を決定的に対応づけることができませんでした',
      });
    }
  }

  // ---- Transaction timing (signing dates) ----
  {
    const dateByFile = new Map<string, { dates: Set<string>; cite: NarrativeSentence }>();
    const filesWithSigning = new Set<string>();
    for (const sentence of sentences) {
      if (!/签署|签订/.test(sentence.text)) continue;
      filesWithSigning.add(sentence.file);
      for (const match of sentence.text.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) {
        const date = `${match[1]}-${(match[2] ?? '').padStart(2, '0')}-${(match[3] ?? '').padStart(2, '0')}`;
        let entry = dateByFile.get(sentence.file);
        if (!entry) {
          entry = { dates: new Set(), cite: sentence };
          dateByFile.set(sentence.file, entry);
        }
        entry.dates.add(date);
      }
    }
    if (dateByFile.size >= 2) {
      const allDates = new Set<string>();
      for (const entry of dateByFile.values()) for (const date of entry.dates) allDates.add(date);
      if (allDates.size === 1) {
        const only = [...allDates][0] ?? '';
        outcomes.push({
          topic: 'timing', outcome: 'consistent', files: [...dateByFile.keys()],
          detail: `consistent — every document states the same signing date (${only})`,
          detailJa: `一致 — 全ての文書が同じ署名日（${only}）を記載しています`,
        });
      } else {
        const entries = [...dateByFile.entries()];
        const first = entries[0];
        const differing = entries.find(([, entry]) => [...entry.dates].some((date) => !(first?.[1].dates.has(date) ?? true)));
        const a = first?.[1].cite;
        const b = differing?.[1].cite;
        const dateA = first ? [...first[1].dates][0] : '';
        const dateB = differing ? [...differing[1].dates].find((date) => !(first?.[1].dates.has(date) ?? true)) ?? '' : '';
        outcomes.push({
          topic: 'timing', outcome: 'inconsistent', files: [...dateByFile.keys()],
          detail: `inconsistent — the signing date is ${dateA} in ${first?.[0]} but ${dateB} in ${differing?.[0]}`,
          detailJa: `矛盾 — 署名日が ${first?.[0]} では${dateA}、${differing?.[0]} では${dateB}です`,
        });
        if (a && b) {
          makeFinding('timing', a, b,
            `Inconsistent signing dates: ${dateA} in ${a.file} versus ${dateB} in ${b.file}`,
            `署名日の記載が一致しません：${a.file} は${dateA}、${b.file} は${dateB}です`,
            `Detected by the deterministic narrative cross-check: the agreement's signing date is stated as ${dateA} in ${a.file} (${a.location}) and as ${dateB} in ${b.file} (${b.location}).`,
            `決定的な文章照合で検出されました。協議の署名日は ${a.file}（${a.location}）で${dateA}、${b.file}（${b.location}）で${dateB}とされています。`);
        }
      }
    } else if (filesWithSigning.size >= 2) {
      outcomes.push({
        topic: 'timing', outcome: 'needs-confirmation', files: [...filesWithSigning],
        detail: 'signing is described in two or more documents, but a signing date could be extracted in fewer than two of them',
        detailJa: '署名については2文書以上に記載がありますが、署名日を抽出できたのは2文書未満です',
      });
    } else {
      notComparable('timing', [...filesWithSigning],
        `a signing is described in ${filesWithSigning.size} document(s) only, so there is nothing to cross-check`,
        `署名の記載があるのは${filesWithSigning.size}文書のみで、照合する対象がありません`);
    }
  }

  // ---- Parties and their roles (transfer pairs) ----
  {
    // A transferor with two transferees is not a contradiction
    // when the documents describe different transfers (one
    // seller selling to two buyers under two agreements, each
    // buyer's report naming only its own): pair sets are
    // compared by coverage. A conflict requires two documents
    // that BOTH state the transferor's full pair set (two or
    // more transferees) and disagree on it; a partial
    // description that fits inside another document's fuller
    // set is consistent with it, and partial descriptions that
    // cannot be aligned are recorded as requiring
    // confirmation. The transferor capture is reduced to the
    // name itself — the raw run of text before 将其持有的 can
    // span a whole clause ("…简式权益变动报告书本次权益变动指
    // 物美集团将其持有的…"), so the name is the segment after
    // the last function marker, and an implausible length
    // rejects the pair.
    const pairByFile = new Map<string, Map<string, Set<string>>>();
    const citeByPair = new Map<string, NarrativeSentence>();
    const reduceTransferor = (raw: string): string | null => {
      const segments = raw.split(/[指：:《》、说称]/);
      const tail = (segments[segments.length - 1] ?? '').replace(/^(控股股东|空股股东|股东)/, '');
      return tail.length >= 2 && tail.length <= 16 ? tail : null;
    };
    // The extraction runs over page segments, not sentences:
    // a text that chains transfers ("…转让给杭州景祺；将其
    // 持有的…转让给厦门联芯美") names the transferor once and
    // chains the second clause after a semicolon, which the
    // sentence split would sever. A clause without its own
    // transferor inherits the last one named in the segment;
    // the citation is the clause around the match.
    for (const file of files) {
      for (const segment of narrativePageSegments(file.text)) {
        let lastFrom: string | null = null;
        for (const match of segment.text.matchAll(/(?:([^，。；、\s]{2,24}?)将其持有的|将其持有的)[^。；]*?转让给([^，。；、\s]{2,24})/g)) {
          const reduced = match[1] ? reduceTransferor(match[1]) : null;
          if (reduced) lastFrom = reduced;
          const from = reduced ?? lastFrom;
          const to = match[2] ?? '';
          if (!from || !to) continue;
          const clauseStart = Math.max(
            segment.text.lastIndexOf('。', match.index),
            segment.text.lastIndexOf('；', match.index),
            segment.text.lastIndexOf('！', match.index),
            segment.text.lastIndexOf('？', match.index),
          ) + 1;
          const clauseEnds = ['。', '；', '！', '？']
            .map((delimiter) => segment.text.indexOf(delimiter, match.index))
            .filter((index) => index >= 0);
          const clauseEnd = clauseEnds.length > 0 ? Math.min(...clauseEnds) + 1 : segment.text.length;
          const citation: NarrativeSentence = {
            file: file.name,
            location: `Page ${segment.page}`,
            text: segment.text.slice(clauseStart, clauseEnd).replace(/\s+/g, ' ').trim(),
          };
          let perFrom = pairByFile.get(file.name);
          if (!perFrom) {
            perFrom = new Map();
            pairByFile.set(file.name, perFrom);
          }
          let tos = perFrom.get(from);
          if (!tos) {
            tos = new Set();
            perFrom.set(from, tos);
          }
          tos.add(to);
          citeByPair.set(`${file.name}${from}${to}`, citation);
        }
      }
    }
    const filesWithPairs = [...pairByFile.keys()];
    if (filesWithPairs.length >= 2) {
      let conflict: { from: string; aFile: string; aTo: string; bFile: string; bTo: string } | null = null;
      let unaligned = false;
      const froms = new Set<string>();
      for (const perFrom of pairByFile.values()) for (const from of perFrom.keys()) froms.add(from);
      for (const from of froms) {
        const stated = filesWithPairs
          .map((file) => ({ file, tos: pairByFile.get(file)?.get(from) }))
          .filter((item) => item.tos !== undefined) as { file: string; tos: Set<string> }[];
        if (stated.length < 2) continue;
        const full = stated.filter((item) => item.tos.size >= 2);
        if (full.length >= 2) {
          const first = full[0];
          const differing = full.find((item) => [...item.tos].sort().join('/') !== [...(first?.tos ?? [])].sort().join('/'));
          if (first && differing) {
            const aTo = [...first.tos][0] ?? '';
            const bTo = [...differing.tos].find((to) => !first.tos.has(to)) ?? [...differing.tos][0] ?? '';
            conflict = { from, aFile: first.file, aTo, bFile: differing.file, bTo };
            break;
          }
          continue;
        }
        // No two full descriptions: consistent when every
        // partial set fits inside the largest stated set.
        const largest = stated.reduce((max, item) => (item.tos.size > max.tos.size ? item : max), stated[0] as { file: string; tos: Set<string> });
        const fits = stated.every((item) => [...item.tos].every((to) => largest?.tos.has(to)));
        if (!fits) unaligned = true;
      }
      if (conflict) {
        const a = citeByPair.get(`${conflict.aFile}${conflict.from}${conflict.aTo}`);
        const b = citeByPair.get(`${conflict.bFile}${conflict.from}${conflict.bTo}`);
        outcomes.push({
          topic: 'parties', outcome: 'inconsistent', files: filesWithPairs,
          detail: `inconsistent — ${conflict.aFile} states ${conflict.from} transfers to ${conflict.aTo}, while ${conflict.bFile} states ${conflict.bTo}`,
          detailJa: `矛盾 — ${conflict.aFile} は ${conflict.from} から ${conflict.aTo} への譲渡、${conflict.bFile} は ${conflict.bTo} への譲渡と記載しています`,
        });
        if (a && b) {
          makeFinding('parties', a, b,
            `Inconsistent transfer parties: ${a.file} states ${conflict.from} transfers shares to ${conflict.aTo}, while ${b.file} states ${conflict.bTo}`,
            `譲渡の当事者の記載が一致しません：${a.file} は ${conflict.from} から ${conflict.aTo} へ、${b.file} は ${conflict.bTo} への譲渡としています`,
            `Detected by the deterministic narrative cross-check: ${a.file} (${a.location}) states that ${conflict.from} transfers its shares to ${conflict.aTo}, while ${b.file} (${b.location}) states the transferee as ${conflict.bTo}. Both documents state the transferor's full set of transferees, and the sets disagree.`,
            `決定的な文章照合で検出されました。${a.file}（${a.location}）は ${conflict.from} から ${conflict.aTo} への譲渡、${b.file}（${b.location}）は ${conflict.bTo} への譲渡としています。両文書とも譲渡人の譲受人全体を記載しており、その集合が一致しません。`);
        }
      } else if (unaligned) {
        outcomes.push({
          topic: 'parties', outcome: 'needs-confirmation', files: filesWithPairs,
          detail: 'transfer pairs are stated in two or more documents but the partial descriptions cannot be aligned deterministically (no two documents state the same transferor\'s full transferee set)',
          detailJa: '譲渡の対応は2文書以上に記載がありますが、部分的な記載同士を決定的に対応づけることができません（同じ譲渡人の譲受人全体を記載した文書が2つありません）',
        });
      } else {
        outcomes.push({
          topic: 'parties', outcome: 'consistent', files: filesWithPairs,
          detail: 'consistent — every stated transferor→transferee pair agrees with the pairs stated in the other documents (partial descriptions fit inside the fuller ones)',
          detailJa: '一致 — 譲渡人→譲受人の対応は文書間で一致しています（部分的な記載は全体の記載の中に収まります）',
        });
      }
    } else if (filesWithPairs.length === 1) {
      notComparable('parties', filesWithPairs,
        'transfer pairs are stated in one document only, so there is nothing to cross-check',
        '譲渡の対応が記載されているのは1文書のみで、照合する対象がありません');
    } else {
      const roleFiles = new Set(sentences.filter((sentence) => /转让方|受让方|信息披露义务人/.test(sentence.text)).map((sentence) => sentence.file));
      if (roleFiles.size >= 2) {
        outcomes.push({
          topic: 'parties', outcome: 'needs-confirmation', files: [...roleFiles],
          detail: 'party roles are described in two or more documents, but no transferor→transferee pair could be extracted deterministically',
          detailJa: '当事者の役割は2文書以上に記載がありますが、譲渡人→譲受人の対応を決定的に抽出できませんでした',
        });
      } else {
        notComparable('parties', [...roleFiles], 'no transfer pair is stated in any document', '譲渡の対応はどの文書にも記載されていません');
      }
    }
  }

  // ---- Prose-only topics: transaction purpose, rights and
  // obligations. Differing prose is recorded as requiring
  // further confirmation; only verbatim-identical statements
  // count as consistent, and neither state is ever a finding.
  const proseTopic = (topic: AgentNarrativeTopicKey, selector: RegExp, nameEn: string, nameJa: string): void => {
    const perFile = new Map<string, NarrativeSentence[]>();
    for (const sentence of sentences) {
      if (!selector.test(sentence.text)) continue;
      const list = perFile.get(sentence.file) ?? [];
      list.push(sentence);
      perFile.set(sentence.file, list);
    }
    const normalize = (text: string): string => text.replace(/[\s，。；：、"'《》（）()√□]/g, '');
    if (perFile.size >= 2) {
      const normalized = [...perFile.values()].map((list) => list.map((sentence) => normalize(sentence.text)).join(''));
      if (new Set(normalized).size === 1) {
        outcomes.push({
          topic, outcome: 'consistent', files: [...perFile.keys()],
          detail: `consistent — the ${nameEn} statements are identical across the documents`,
          detailJa: `一致 — ${nameJa}の記載は文書間で同一です`,
        });
      } else {
        outcomes.push({
          topic, outcome: 'needs-confirmation', files: [...perFile.keys()],
          detail: `the ${nameEn} is stated in prose in ${perFile.size} documents and the wording differs; whether the statements conflict cannot be settled by a deterministic reading`,
          detailJa: `${nameJa}は${perFile.size}文書に文章で記載され文面が異なります。決定的な読みでは矛盾かどうかを確定できません`,
        });
      }
    } else if (perFile.size === 1) {
      notComparable(topic, [...perFile.keys()],
        `the ${nameEn} is stated in one document only, so there is nothing to cross-check`,
        `${nameJa}が記載されているのは1文書のみで、照合する対象がありません`);
    } else {
      notComparable(topic, [], `no ${nameEn} statement appears in any document`, `${nameJa}の記載はどの文書にもありません`);
    }
  };
  proseTopic('purpose', /目的|旨在/, 'transaction purpose', '取引目的');
  proseTopic('rights', /承诺|保证|义务|不得/, 'rights and obligations', '権利義務');

  const order: AgentNarrativeTopicKey[] = ['parties', 'purpose', 'funding', 'payment', 'rights', 'timing'];
  outcomes.sort((a, b) => order.indexOf(a.topic) - order.indexOf(b.topic));
  return { outcomes, findings };
}

/** The machine-readable comparison coverage record (DR-G25),
 * counted from the bundle itself: every value group with its
 * comparison key (entity, attribute, basis), its values with
 * sources, and its outcome — consistent, inconsistent, or
 * excluded with the reason — plus the narrative topics'
 * outcomes. */
export function buildComparisonCoverageRecord(
  bundle: {
    values: readonly AgentDataValue[];
    structure: AgentDataStructure;
    comparabilityExclusions: readonly AgentDataComparabilityExclusion[];
  },
  narrativeOutcomes: readonly AgentNarrativeTopicOutcome[],
): AgentComparisonCoverageRecord {
  const keyOf = (entity: string, attribute: string, basis?: string): string => `${entity}${attribute}${basis ?? ''}`;
  const exclusions = new Map(bundle.comparabilityExclusions.map((exclusion) => [
    keyOf(exclusion.entity, exclusion.attribute, exclusion.basis),
    exclusion,
  ]));
  const valueGroups = groupAgentDataValues(bundle.values, bundle.structure).map((group) => {
    const exclusion = exclusions.get(keyOf(group.entity, group.attribute, group.basis || undefined));
    const values = [...group.byValue.values()].map((entry) => ({
      value: entry.value, file: entry.file, location: entry.location,
    }));
    const base = {
      entity: group.entity,
      attribute: group.attribute,
      ...(group.basis ? { basis: group.basis } : {}),
      values,
    };
    if (exclusion) {
      return {
        ...base,
        outcome: 'excluded' as const,
        reason: `the ${exclusion.dimensions.join(' / ')} marker appears on one side only, so the values were not stated on the same basis`,
      };
    }
    return { ...base, outcome: group.byValue.size >= 2 ? 'inconsistent' as const : 'consistent' as const };
  });
  return {
    kind: 'comparison-coverage',
    documents: [...new Set(bundle.values.map((entry) => entry.file).filter(Boolean))],
    valueGroups,
    narrativeTopics: narrativeOutcomes.map((outcome) => ({
      topic: outcome.topic, outcome: outcome.outcome, detail: outcome.detail,
    })),
  };
}

export function synthesizeDeterministicCandidatePickups(
  parsed: Extract<AgentReconciliationParseResult, { ok: true }>,
  gated: AgentDataPairGateResult,
  bundle: {
    values: readonly AgentDataValue[];
    structure: AgentDataStructure;
    candidates: readonly AgentDataValueMismatch[];
  },
  japanese: boolean,
): AgentDataCandidatePickupResult {
  const { candidateGroups } = buildPairAnchorGroups(bundle);
  const covered = new Set<number>();
  parsed.findings.forEach((finding, position) => {
    const source = parsed.sources[position];
    if (source?.kind === 'candidate' && gated.findings.includes(finding)) {
      covered.add(source.index);
    }
  });
  // Coverage is not limited to candidate-built findings: a
  // surviving finding of ANY origin that anchors to the
  // candidate's own group with exactly the candidate's value
  // pair already states the inconsistency the candidate names,
  // so synthesizing a second finding for it would publish the
  // same pair twice (the production 8c49293c replay before this
  // adjustment: R1 survived as the model's kept original AND
  // was synthesized). The pair match stays exact — see
  // findingCoversCandidateGroup.
  bundle.candidates.forEach((candidate, index) => {
    if (covered.has(index)) return;
    const group = candidateGroups[index];
    if (!group) return;
    if (gated.findings.some((finding) => findingCoversCandidateGroup(finding, group))) {
      covered.add(index);
    }
  });
  const findings: AgentDataFinding[] = [];
  let pickedUpCount = 0;
  bundle.candidates.forEach((candidate, index) => {
    if (covered.has(index)) return;
    const group = candidateGroups[index];
    if (!group || group.values.length < 2) return;
    const firstValue = group.values[0];
    const secondValue = group.values[1];
    if (!firstValue || !secondValue) return;
    const firstEntry = candidate.values.find((entry) => entry.value === firstValue.raw) ?? candidate.values[0];
    const secondEntry = candidate.values.find((entry) => entry.value === secondValue.raw) ?? candidate.values[1] ?? firstEntry;
    if (!firstEntry || !secondEntry) return;
    const attributeLabel = japanese
      ? candidate.attribute
      : (AGENT_AUDIT_ATTRIBUTE_ENGLISH_LABELS[candidate.attribute] ?? candidate.attribute);
    // Report context (external evaluation stage 2, 2026-12-02),
    // attached at synthesis where the candidate's own entries
    // identify everything precisely: the attribute (hence the
    // impact category), the group's full statement list when it
    // holds more than the cited pair, the program-sliced
    // sentence context of each cited value (looked up in the
    // value table by entity, file and value — never by value
    // alone, so another entity's sentence is never borrowed),
    // and the ratio sum check when the table supports it.
    const statements = candidateStatementList(bundle.values, candidate, bundle.structure);
    const contextFor = (entry: { file: string }, raw: string): string | undefined =>
      bundle.values.find(
        // DR-G26: the same resolution the grouping uses — a
        // sentence recorded under the short name must be found
        // for a candidate whose entity is the full name.
        (value) => resolveAgentDataEntity(value.entity, bundle.structure) === resolveAgentDataEntity(candidate.entity, bundle.structure)
          && value.file === entry.file && value.value === raw,
      )?.context;
    const contextA = contextFor(firstEntry, firstValue.raw);
    const contextB = contextFor(secondEntry, secondValue.raw);
    const corroboration = ratioSumCorroboration(
      bundle.values,
      candidate,
      firstEntry.file,
      secondEntry.file,
      japanese,
    );
    const correction = findingCorrectionLines(bundle.values, candidate, japanese, bundle.structure);
    const finding: AgentDataFinding = {
      claim: japanese
        ? `${candidate.entity}の${candidate.attribute}について、${firstValue.raw}と${secondValue.raw}という異なる値が示されています`
        : `Inconsistent ${attributeLabel} values for ${candidate.entity}: ${firstValue.raw} versus ${secondValue.raw}`,
      explanation: japanese
        ? `値の照合で検出された食い違いです。${firstEntry.file}（${firstEntry.location}）では${firstValue.raw}、${secondEntry.file}（${secondEntry.location}）では${secondValue.raw}とされています。`
        : `Detected by the deterministic value cross-check: ${firstEntry.file} (${firstEntry.location}) states ${firstValue.raw}, while ${secondEntry.file} (${secondEntry.location}) states ${secondValue.raw}.`,
      evidence: firstValue.raw,
      file: firstEntry.file,
      location: firstEntry.location,
      evidenceB: secondValue.raw,
      fileB: secondEntry.file,
      locationB: secondEntry.location,
      severity: deterministicCandidateSeverity(candidate.attribute, firstEntry.file === secondEntry.file),
      attribute: candidate.attribute,
      ...(contextA && contextA !== firstValue.raw ? { context: contextA } : {}),
      ...(contextB && contextB !== secondValue.raw ? { contextB } : {}),
      ...(statements.length > 2 ? { statements } : {}),
      ...(corroboration.length > 0 ? { corroboration } : {}),
      ...(correction.suggestedCorrection ? { suggestedCorrection: correction.suggestedCorrection } : {}),
      ...(correction.difference ? { difference: correction.difference } : {}),
      origin: 'deterministic-candidate',
      classification: 'confirmed',
    };
    if (!findingAnchoredToGroup(finding, group)) return;
    findings.push(finding);
    pickedUpCount += 1;
  });
  // Group-sum findings (stage 3, adjudication B): a holder
  // group whose stated shares of one whole do not total 100%
  // is an inconsistency of the table itself, independent of
  // any pair candidate inside it — synthesized from the value
  // table alone, on the same deterministic footing.
  for (const anomaly of computeAgentRatioGroupSumAnomalies(bundle.values, bundle.structure)) {
    const totalText = `${formatAgentPercentSum(anomaly.total)}%`;
    const referenceText = `${formatAgentPercentSum(anomaly.reference.total)}%`;
    // M&A-1 (stage 3 re-rerun): a computed total is not audit
    // evidence on its own — the finding states both sides'
    // original ratios verbatim with their sum formulas, so the
    // reader can recompute 105% and 100% from the cited values
    // instead of taking the totals on trust.
    const sumFormula = (members: readonly { value: string }[], total: string): string =>
      `${members.map((member) => member.value).join(' + ')} = ${total}`;
    const formulaLine = japanese
      ? `比率の内訳：${anomaly.file}（${anomaly.location}）：${sumFormula(anomaly.members, totalText)}；${anomaly.reference.file}（${anomaly.reference.location}）：${sumFormula(anomaly.referenceMembers, referenceText)}。`
      : `The ratios as stated: ${anomaly.file} (${anomaly.location}): ${sumFormula(anomaly.members, totalText)}; ${anomaly.reference.file} (${anomaly.reference.location}): ${sumFormula(anomaly.referenceMembers, referenceText)}.`;
    findings.push({
      claim: japanese
        ? `${anomaly.file}（${anomaly.location}）で同じ全体の構成比率として記載された ${anomaly.entities.join('、')} の比率の合計が ${totalText} で、100% になっていません`
        : `The ratios stated together in ${anomaly.file} (${anomaly.location}) for ${anomaly.entities.join(', ')} total ${totalText}, not 100%`,
      explanation: japanese
        ? `決定的な比率グループ合計チェックで検出されました。${anomaly.file}（${anomaly.location}）では同じ全体の構成比率が合計 ${totalText} になりますが、同じグループは ${anomaly.reference.file}（${anomaly.reference.location}）では合計 ${referenceText} です。同一の全体の構成比率は 100% にならなければなりません。${formulaLine}`
        : `Detected by the deterministic ratio group-sum check: in ${anomaly.file} (${anomaly.location}) the ratios of the same holder group, each a share of the same whole, total ${totalText}, while the same group totals ${referenceText} in ${anomaly.reference.file} (${anomaly.reference.location}). Shares of one whole must total 100%. ${formulaLine}`,
      // M&A-2 (stage 3 round 3): the Evidence column itself
      // carries the sum formula — every constituent ratio as
      // stated, with the total — not the computed total alone,
      // so a reader of the Evidence column alone can recompute
      // both sides from the original ratios.
      evidence: sumFormula(anomaly.members, totalText),
      file: anomaly.file,
      location: anomaly.location,
      evidenceB: sumFormula(anomaly.referenceMembers, referenceText),
      fileB: anomaly.reference.file,
      locationB: anomaly.reference.location,
      // DR-G26: every constituent ratio's own sentence, quoted
      // as Evidence — the sum formula alone does not prove the
      // ratios it sums. Deduplicated on (value, file, location,
      // context): a ratio stated identically on both pages is
      // quoted once, with its own page's sentence.
      evidenceDetails: [...anomaly.members.map((member) => ({
        value: member.value, file: anomaly.file, location: member.location,
        ...(member.context ? { context: member.context } : {}),
      })), ...anomaly.referenceMembers.map((member) => ({
        value: member.value, file: anomaly.reference.file, location: member.location,
        ...(member.context ? { context: member.context } : {}),
      }))].filter((detail, index, list) => list.findIndex((other) => other.value === detail.value && other.file === detail.file && other.location === detail.location && other.context === detail.context) === index),
      severity: 'high',
      attribute: '比率・持分',
      statements: [
        ...anomaly.members.map((member) => ({
          value: member.value, file: anomaly.file, location: member.location,
        })),
        ...anomaly.referenceMembers.map((member) => ({
          value: member.value, file: anomaly.reference.file, location: member.location,
        })),
      ],
      origin: 'deterministic-candidate',
      classification: 'confirmed',
    });
    pickedUpCount += 1;
  }
  return { findings, pickedUpCount };
}

/**
 * attachment_reconciler (misreading countermeasure design §2,
 * layer 2 — the single most effective move): the step the planner
 * issues after the last analyzer step of an inconsistency-audit
 * run, and only then. It makes exactly one model call over
 * deterministic material — the merged findings, the layer-1
 * value-mismatch candidates and the structure map; never raw
 * chunk text — and applies the pairing discipline: a finding
 * survives only with one attribute, both sides in the same
 * entity's and agreement's scope, and two differing values shown
 * by two citations; boilerplate status disclosures and unresolved
 * abbreviations are dropped; candidates that satisfy the
 * discipline are picked up into findings.
 *
 * Mode comes from ORIGIN_AGENT_FINDINGS_RECONCILIATION_ENABLED at
 * execution time (the planner issues the step only when the mode
 * was on at plan time; a switch turned off in between degrades
 * the step to an identity pass-through rather than failing a run
 * over a configuration change). The vetted list then passes the
 * deterministic pair gate (D3, applyAgentDataPairGate): a finding
 * whose cited pair does not stand in the value table does not
 * publish, in either mode's judgment — shadow records the gated
 * list and the 'no-pair' drops exactly as enforce publishes
 * them, and still ships the original bundle untouched. Behind
 * the gate, the deterministic candidate pickup (案B, gate
 * diagnosis 2026-11-26) synthesizes findings for candidates the
 * model's output left uncovered, so a candidate's survival no
 * longer depends on the model alone. When candidates exist but
 * the judged list — vetted, gated and picked up — is still
 * empty, the circuit breaker trips (adjudication 2026-11-29,
 * replacing the earlier fail-closed AGENT_RECONCILIATION_NO_
 * FINDINGS): an all-dropped outcome is a gate fault, not
 * strictness, so the step delivers the merged findings snapshot
 * with the judgment record and the breaker mark attached,
 * instead of failing with an empty delivery. Shadow never fails
 * the step and never changes the deliverable — an unjudgeable
 * reconciliation is recorded with `failed: true` and the
 * original bundle passes through; a judged-but-empty one now
 * records the breaker instead of the failure code.
 */
export async function executeAttachmentReconciler(
  params: ToolParams,
  context?: AgentAttachmentToolContext,
): Promise<ToolResult> {
  const tool = 'attachment_reconciler' as const;
  // Dispatch timing collection (D7 countermeasure A): same
  // discipline as the analyzer's — every dispatch appends in
  // order, an empty list attaches nothing.
  const modelCallTimings: AgentModelCallTiming[] = [];
  const fail = (message: string, diagnosticArtifact?: string): ToolResult => ({
    ok: false,
    tool,
    message,
    ...(diagnosticArtifact !== undefined ? { diagnosticArtifact } : {}),
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  });
  const loaded = await loadBoundData(tool, params, context);
  if ('failure' in loaded) return loaded.failure;
  const { view, files } = loaded.data;
  const goalInstruction = typeof params.instruction === 'string' ? params.instruction : '';
  if (typeof params.content !== 'string' || params.content.trim().length === 0) {
    // Without the last analyzer step's bundle there is nothing to
    // reconcile; refuse instead of reporting an empty audit.
    return fail('AGENT_STEP_INPUT_UNAVAILABLE');
  }
  const bundle = parseAuditBundle(params.content, view);
  if (!bundle) return fail('AGENT_DATA_OUTPUT_INVALID');

  const buildArtifact = (input: {
    findings: AgentDataFinding[];
    content: string;
    summary?: AgentDataReconciliationSummary;
    reconciledFindings?: AgentDataFinding[];
  }): string => JSON.stringify({
    kind: 'data-analysis',
    content: input.content,
    outputKind: 'findings',
    findings: input.findings,
    ...(bundle.hasAuditSections
      ? {
          values: bundle.values,
          structure: bundle.structure,
          candidates: bundle.candidates,
          comparabilityExclusions: bundle.comparabilityExclusions,
        }
      : {}),
    ...(input.summary ? { reconciliation: input.summary } : {}),
    ...(input.reconciledFindings ? { reconciledFindings: input.reconciledFindings } : {}),
    ...(bundle.coverage !== undefined ? { coverage: bundle.coverage } : {}),
    ...(bundle.chunkRange !== undefined ? { chunkRange: bundle.chunkRange } : {}),
  });
  const passThrough = (summary?: AgentDataReconciliationSummary): ToolResult => ({
    ok: true,
    tool,
    artifact: buildArtifact({
      findings: bundle.findings,
      content: renderFindings(bundle.findings, goalInstruction, auditReportContextOf(bundle)),
      ...(summary ? { summary } : {}),
    }),
    message: summary
      ? `Attachment findings reconciliation recorded in shadow (candidates ${summary.candidateCount}, kept ${summary.keptCount}, dropped ${summary.droppedCount}, picked up ${summary.pickedUpCount}).`
      : 'Attachment findings passed through without reconciliation.',
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  });

  const mode = agentFindingsReconciliationMode(context?.env ?? process.env);
  if (mode === 'off') return passThrough();
  // A shadow failure records the code the step would have failed
  // with under enforce (D4): nothing was judged, so neither index
  // list is carried, but the reason always is.
  const shadowFailure = (failureCode: string): ToolResult => passThrough({
    mode: 'shadow',
    candidateCount: bundle.candidates.length,
    keptCount: 0,
    droppedCount: 0,
    droppedReasons: {},
    pickedUpCount: 0,
    failed: true,
    failureCode,
  });

  const modelCall = context?.modelCall ?? createAgentModelExecutor(context?.env ?? process.env);
  const sleepMs = context?.sleepMs ?? defaultSleepMs;
  // Timing capture below the transient-retry caller, exactly as
  // in the analyzer (D7 countermeasure A): every dispatch appends
  // one entry; results pass through untouched.
  const timedModelCall: AgentModelExecutor = async (input) => {
    const result = await modelCall(input);
    if (result.timing && modelCallTimings.length < MAX_AGENT_MODEL_CALL_TIMINGS_PER_STEP) {
      modelCallTimings.push(result.timing);
    }
    return result;
  };
  const callModelWithTransientRetry = createTransientRetryCaller(timedModelCall, sleepMs);
  const instruction = reconcilerInstruction(goalInstruction);
  const userText = reconcilerMaterials(bundle);
  const first = await callModelWithTransientRetry({ instruction, userText, goal: goalInstruction });
  if (first.ok === false) {
    if (mode === 'shadow') return shadowFailure(first.code);
    return fail(analyzerProviderFailureMessage(first));
  }
  let parsed = parseReconciliationOutput(first.text, bundle.findings.length, bundle.candidates.length);
  if (!parsed.ok) {
    // Exactly one repair retry, told the concrete defect class —
    // the same discipline as the analyzer's parse repair.
    const repair = await callModelWithTransientRetry({
      instruction: `${instruction}前回の応答は指定のJSON形式に適合しませんでした。各所見にはclaim・explanation・evidence・evidenceBとsource（kind と番号）を必ず含め、JSONだけを返してください。`,
      userText,
      goal: goalInstruction,
    });
    if (repair.ok === false) {
      if (mode === 'shadow') return shadowFailure(repair.code);
      return fail(analyzerProviderFailureMessage(repair));
    }
    parsed = parseReconciliationOutput(repair.text, bundle.findings.length, bundle.candidates.length);
    if (!parsed.ok) {
      if (mode === 'shadow') return shadowFailure('AGENT_RECONCILIATION_OUTPUT_INVALID');
      return fail('AGENT_RECONCILIATION_OUTPUT_INVALID');
    }
  }
  // The pair gate (D3): the vetted list publishes only the
  // findings whose cited pair stands in the value table. Audit
  // bundles only — a bundle without the layer-1 sections has no
  // table to anchor against and keeps the pre-gate judgment.
  const gated: AgentDataPairGateResult = bundle.hasAuditSections
    ? applyAgentDataPairGate(parsed, bundle)
    : {
        findings: parsed.findings,
        keptIndexes: parsed.keptIndexes,
        dropped: parsed.dropped,
        pickedUpCount: parsed.pickedUpCount,
        gatedOutKeptIndexes: [] as number[],
        relinkedCount: 0,
      };
  // The deterministic candidate pickup (案B, gate diagnosis
  // 2026-11-26): candidates the model's output left uncovered
  // are synthesized into findings from the candidate alone, so
  // a candidate's survival no longer depends on the model alone.
  // Audit bundles only, like the gate — the pickup anchors
  // against the same layer-1 material.
  const pickup = bundle.hasAuditSections
    ? synthesizeDeterministicCandidatePickups(
        parsed,
        gated,
        bundle,
        agentGoalRendersJapaneseLabels(goalInstruction),
      )
    : { findings: [] as AgentDataFinding[], pickedUpCount: 0 };
  const judgedFindings = [...gated.findings, ...pickup.findings];
  // Report context for the delivered findings (external
  // evaluation stage 2, 2026-12-02): kept findings inherit their
  // covered candidate's attribute, statement list and
  // corroboration, and every finding inherits the sentence
  // context of the values it cites. Only the enforce delivery
  // below renders from this list — the shadow and breaker paths
  // keep delivering the un-enriched snapshots they document.
  const judgedWithContext = bundle.hasAuditSections
    ? attachFindingReportContext(
        judgedFindings,
        bundle,
        agentGoalRendersJapaneseLabels(goalInstruction),
      )
    : judgedFindings;
  const summary: AgentDataReconciliationSummary = {
    mode,
    candidateCount: bundle.candidates.length,
    keptCount: gated.keptIndexes.length,
    droppedCount: gated.dropped.length,
    droppedReasons: countReconciliationDropReasons(gated.dropped),
    pickedUpCount: gated.pickedUpCount + pickup.pickedUpCount,
    // Which findings were kept/dropped (対策1(a)): the judged case
    // only — the shadow-failure summaries built earlier carry
    // neither list, because nothing was judged there.
    keptIndexes: gated.keptIndexes,
    droppedIndexes: gated.dropped.map((dropped) => ({
      index: dropped.index,
      reason: dropped.reason,
      ...(dropped.canonicalReason ? { canonicalReason: dropped.canonicalReason } : {}),
    })),
    ...(bundle.hasAuditSections && gated.relinkedCount > 0 ? { relinkedCount: gated.relinkedCount } : {}),
  };
  if (judgedFindings.length === 0 && (bundle.candidates.length > 0 || parsed.findings.length > 0)) {
    // The circuit breaker (adjudication 2026-11-29): candidates
    // existed and the gate passed zero. An all-dropped outcome
    // is treated as a gate fault, not as strictness — the run
    // must not deliver nothing. Instead of the previous
    // fail-closed AGENT_RECONCILIATION_NO_FINDINGS, the step
    // delivers the last snapshot that passed the deterministic
    // gates — the merged findings, which cleared the analyzer's
    // coverage gates to reach this step — with the full judgment
    // record attached and the breaker marked in the summary, so
    // the degraded delivery is never mistaken for a vetted one.
    // Shadow already passed the original findings through; it
    // now records the same breaker fact. The C0/案C decomposition
    // (what the model declared vs what the gate removed) stays
    // readable from the summary's kept/dropped indexes and the
    // gated-out list the advancer records.
    const breakerSummary: AgentDataReconciliationSummary = {
      ...summary,
      circuitBreaker: { tripped: true, deliveredSnapshot: 'merged' },
    };
    if (mode === 'shadow') return passThrough(breakerSummary);
    return {
      ok: true,
      tool,
      artifact: buildArtifact({
        findings: bundle.findings,
        content: renderFindings(bundle.findings, goalInstruction, auditReportContextOf(bundle)),
        summary: breakerSummary,
        reconciledFindings: judgedFindings,
      }),
      message: `Attachment findings reconciliation circuit breaker tripped: delivered the merged findings snapshot (candidates ${summary.candidateCount}, kept ${summary.keptCount}, dropped ${summary.droppedCount}, picked up ${summary.pickedUpCount}).`,
      ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
    };
  }
  if (mode === 'shadow') {
    return {
      ok: true,
      tool,
      artifact: buildArtifact({
        findings: bundle.findings,
        content: renderFindings(bundle.findings, goalInstruction, auditReportContextOf(bundle)),
        summary,
        reconciledFindings: judgedFindings,
      }),
      message: `Attachment findings reconciliation recorded in shadow (candidates ${summary.candidateCount}, kept ${summary.keptCount}, dropped ${summary.droppedCount}, picked up ${summary.pickedUpCount}).`,
      ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
    };
  }
  // The narrative cross-check (stage 3 round 3, DR-G25): the
  // documents' prose statements on the six named topics are
  // compared deterministically, substantiated inconsistencies
  // join the delivered findings, and the coverage record —
  // every compared group and topic, with its outcome — rides
  // the report context. A narrative inconsistency the judged
  // findings already report (same attribute, same document
  // pair — the funding-source case, which the value
  // cross-check also catches) is not published twice; the
  // topic's outcome records that the value cross-check
  // reported it too. Enforce delivery only, like the report
  // context enrichment above: the shadow and breaker paths
  // keep delivering the snapshots they document.
  const narrative = bundle.hasAuditSections
    ? computeAgentNarrativeCrossCheck(files, agentGoalRendersJapaneseLabels(goalInstruction))
    : null;
  const dedupedTopics = new Set<AgentNarrativeTopicKey>();
  const narrativeFindings = narrative
    ? narrative.findings.filter((finding) => {
        const covered = judgedWithContext.some((existing) =>
          existing.attribute === finding.attribute
          && ((existing.file === finding.file && existing.fileB === finding.fileB)
            || (existing.file === finding.fileB && existing.fileB === finding.file)));
        if (covered) {
          const topic = (Object.keys(NARRATIVE_TOPIC_LABELS) as AgentNarrativeTopicKey[])
            .find((key) => NARRATIVE_TOPIC_LABELS[key].attribute === finding.attribute);
          if (topic) dedupedTopics.add(topic);
          return false;
        }
        return true;
      })
    : [];
  const narrativeOutcomes = narrative
    ? narrative.outcomes.map((outcome) => (dedupedTopics.has(outcome.topic)
        ? {
            ...outcome,
            detail: `${outcome.detail}. The same inconsistency is also reported by the value cross-check above.`,
            detailJa: `${outcome.detailJa} 同じ矛盾は、値の照合でも上記のとおり報告されています。`,
          }
        : outcome))
    : null;
  const deliveredFindings = [...judgedWithContext, ...narrativeFindings];
  const reportContext: AgentAuditReportContext = {
    ...auditReportContextOf(bundle),
    ...(narrative && narrativeOutcomes
      ? {
          narrativeOutcomes,
          comparisonRecord: buildComparisonCoverageRecord(bundle, narrativeOutcomes),
        }
      : {}),
  };
  return {
    ok: true,
    tool,
    artifact: buildArtifact({
      findings: deliveredFindings,
      content: renderFindings(deliveredFindings, goalInstruction, reportContext),
      summary,
    }),
    message: `Attachment findings reconciled (candidates ${summary.candidateCount}, kept ${summary.keptCount}, dropped ${summary.droppedCount}, picked up ${summary.pickedUpCount}).`,
    ...(modelCallTimings.length > 0 ? { modelCallTimings: [...modelCallTimings] } : {}),
  };
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type OriginCatStateKind } from './OriginCatState';
import MarosukePresence from './marosuke/MarosukePresence';
import AgentTaskBoard from './AgentTaskBoard';
import { getSessionCredential } from '../security/sessionCredentials';
import { fetchOwnerCsrfToken, ownerCsrfHeaders } from '../security/ownerCsrfClient';
import AgentLivePanel, { AgentResearchSourceCards, parseAgentAnswerArtifact, parseAgentResearchArtifact } from './AgentLivePanel';
import FormattedMarkdown from './FormattedMarkdown';
import { saveCheckpointToIndexedDB } from '../agent/indexedDbCheckpointStore';
import { invalidateSharedCheckpoints, loadSharedCheckpoints } from '../agent/agentBoardLocalEntries';
import {
  buildStoredAgentPlan,
  clearAgentPlanFromIndexedDB,
  evaluateStoredAgentPlanRestore,
  loadAgentPlanFromIndexedDB,
  readAgentPlanIdFromUrl,
  saveAgentPlanToIndexedDB,
  writeAgentPlanIdToUrl,
} from '../agent/agentPlanStore';
import type { CheckpointState } from '../agent/checkpointManager';
import {
  AGENT_RUN_SMALL_ADVANCE_BUDGET_MS,
  createAgentRunRecord,
  driveAgentRun,
  fetchAgentRunView,
  type AgentRunAuth,
  type AgentRunView,
} from '../agent/agentRunClient';
import { X } from 'lucide-react';
import { buildAgentCapabilityGuide } from './orinFeatureCatalog';
import { AGENT_GUIDE_COPY } from './agentGuideCopy';
import OriginComposer from './OriginComposer';
import { reportAgentActivity, type AgentActivityStepStatus } from '../agent/agentActivityStore';
import { agentPartialLedgerEnabled, shadowAuditAgentReport } from '../agent/agentPartialLedger';
import { detectSensitiveInput } from '../lib/orchestration/SensitiveInputDetector';

// 状態確認の時間上限（デザイン是正バッチ6、切り分け案1）。
// CodingJobWorkspaceV14 の STATUS_CHECK_TIMEOUT_MS と同値。
const AGENT_STATUS_CHECK_TIMEOUT_MS = 10_000;

type AgentCapability = {
  ready: boolean;
  approvalSigningConfigured: boolean;
  replayProtectionConfigured: boolean;
  browserApprovalEnabled: boolean;
  attachmentsEnabled: boolean;
  freeOnly: boolean;
  costUsd: number;
  paidFallbackEnabled: boolean;
};

const tools = [
  'document_generator',
  'code_interpreter',
  'image_prompt_compiler',
  'web_search_grounding',
  'repository_explorer',
  'file_reader',
  'file_writer',
  'verification_runner',
  'attachment_reader',
  'attachment_analyzer',
] as const;
type AgentTool = (typeof tools)[number];
const isAgentTool = (value: unknown): value is AgentTool => typeof value === 'string' && tools.includes(value as AgentTool);

type AgentPlanStep = { id: string; title: string };
type AgentToolStep = { toolName: AgentTool; params: Record<string, unknown> };
// The attachment summary a plan was bound to (file-input foundation
// F3, design §1.2): names and counts only — the bodies never come
// back to this screen. Shown in the plan so the approver can see the
// data itself is part of what the approval covers.
type AgentPlanAttachments = {
  fileCount: number;
  totalChars: number;
  files: Array<{ name: string; charCount: number }>;
};
type AgentPlan = {
  runId: string;
  planToken: string;
  expiresAt: string;
  selectedTool: AgentTool;
  params: Record<string, unknown>;
  steps: AgentToolStep[];
  goal: string;
  plan: AgentPlanStep[];
  attachments?: AgentPlanAttachments;
};

function parsePlanAttachments(value: unknown): AgentPlanAttachments | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.fileCount !== 'number' || typeof record.totalChars !== 'number' || !Array.isArray(record.files)) return undefined;
  const files: AgentPlanAttachments['files'] = [];
  for (const raw of record.files) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const file = raw as Record<string, unknown>;
    if (typeof file.name === 'string' && typeof file.charCount === 'number') files.push({ name: file.name, charCount: file.charCount });
  }
  return { fileCount: record.fileCount, totalChars: record.totalChars, files };
}

// Plan failures keep their HTTP status and server code (2026-12-23
// triage): collapsing every refusal into one generic line hid whether
// the cause was rate limiting, an ambiguous goal, an unconfigured
// server, or a non-JSON error page, and left nothing to diagnose from.
// Only a safe token code is echoed — never free text from the body.
const SAFE_PLAN_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,79}$/;

export function agentPlanFailureMessage(status: number, code?: string, limitKind?: string): string {
  const safeCode = code && SAFE_PLAN_ERROR_CODE.test(code) ? code : undefined;
  const detail = safeCode ? `（${status} / ${safeCode}）` : `（${status}）`;
  if (safeCode === 'AGENT_ATTACHMENT_TOO_LARGE') {
    return limitKind === 'chunks'
      ? '添付データの量が上限を超えています。ファイルを減らすか、分割してご依頼ください。'
      : '添付データが多すぎて、一度に処理できる計画に収まりませんでした。ファイルを減らすか、分割してご依頼ください。';
  }
  if (status === 429 || safeCode === 'CHAT_RATE_LIMITED') {
    return `依頼が集中しています。少し待ってから、もう一度お試しください。${detail}`;
  }
  if (safeCode === 'AGENT_TOOL_SELECTION_AMBIGUOUS' || safeCode === 'AGENT_MULTI_TOOL_PLAN_REQUIRED') {
    return `何を作る計画か特定できませんでした。対象と成果物を具体的に書いて、もう一度お試しください。${detail}`;
  }
  if (safeCode === 'INVALID_AGENT_GOAL') {
    return `依頼内容を確認できませんでした。内容をご確認のうえ、もう一度お試しください。${detail}`;
  }
  if (status === 503 || safeCode === 'AGENT_APPROVAL_NOT_CONFIGURED') {
    return `今はエージェントを利用できません。時間をおいて、もう一度お試しください。${detail}`;
  }
  if (status >= 500 || safeCode === 'AGENT_PLAN_INTERNAL_ERROR' || safeCode === 'AGENT_PLAN_NON_JSON_RESPONSE' || safeCode === 'AGENT_PLAN_INVALID_RESPONSE') {
    return `サーバー側で問題が起きました。依頼内容の問題ではありません。時間をおいて、もう一度お試しください。${detail}`;
  }
  return `計画を作成できませんでした。依頼内容をご確認のうえ、もう一度お試しください。${detail}`;
}

// 'held' and 'recorded' are the runs-path end states (PR-D2/D3): the
// work now lives in the durable record on the task board, not in this
// screen's stateless execution.
type Phase = 'idle' | 'planning' | 'awaiting_approval' | 'executing' | 'completed' | 'failed' | 'held' | 'recorded';

// The runs path returns no checkpoint object (PR-D1 delivers only the
// artifact body), so the on-device save is a local record built from
// the run id and the delivered body. It carries no file mutation, so
// it can be redisplayed from this screen but never rolled back to.
// The title is fixed at save time from the request text: a research
// artifact is a sources JSON with no headline of its own, so the
// request is the only text that identifies what the result was for.
function localRunCheckpoint(runId: string, artifact: string, title?: string): CheckpointState {
  return {
    checkpointId: `${runId}-runs-v1`,
    taskId: runId,
    executionId: 'agent-run',
    version: 1,
    status: 'completed',
    artifact,
    createdAt: Date.now(),
    ...(title ? { title } : {}),
  };
}
type VerificationKind = 'test' | 'typecheck' | 'lint' | 'build';

// One execution shown in the live panel (agent live view PR-L2). The
// step snapshot and the owner binding are kept in memory only, like
// every other credential in this screen, so the panel can keep
// following the recorded run after this screen's driving stops.
type LiveSession = {
  runId: string;
  steps: AgentToolStep[];
  auth: AgentRunAuth;
};

const AGENT_RUN_TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'expired']);
const AGENT_RUN_LIVE_POLL_INTERVAL_MS = 5000;

function authorizationHeaders(credential: string): HeadersInit {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` };
}

function toolLabel(tool: AgentTool): string {
  const labels: Record<AgentTool, string> = {
    document_generator: '文書を作る',
    code_interpreter: 'コードを作って確認する',
    image_prompt_compiler: '画像を作るための指示文を作る',
    web_search_grounding: 'ウェブで調べる',
    repository_explorer: 'ファイルの一覧を見る',
    file_reader: 'ファイルを読む',
    file_writer: 'ファイルを作る・直す',
    verification_runner: 'テストと動作確認',
    attachment_reader: '添付データを読む',
    attachment_analyzer: 'データを読み解いて処理する',
  };
  return labels[tool];
}

function hasExecutableParams(tool: AgentTool, params: Record<string, unknown>): boolean {
  if (tool === 'web_search_grounding') return typeof params.query === 'string' && params.query.trim().length > 0;
  if (tool === 'file_writer') {
    if (typeof params.path !== 'string' || params.path.trim().length === 0) return false;
    return (typeof params.content === 'string' && params.content.length > 0)
      || params.contentFromPreviousArtifact === true
      || typeof params.contentFromStep === 'number';
  }
  if (tool === 'attachment_reader') {
    return typeof params.attachmentSetId === 'string' && params.attachmentSetId.trim().length > 0
      && typeof params.setDigest === 'string' && params.setDigest.trim().length > 0;
  }
  if (tool === 'attachment_analyzer') {
    return typeof params.attachmentSetId === 'string' && params.attachmentSetId.trim().length > 0
      && typeof params.setDigest === 'string' && params.setDigest.trim().length > 0
      && typeof params.chunkCount === 'number' && params.chunkCount > 0;
  }
  if (tool === 'file_reader') return typeof params.path === 'string' && params.path.trim().length > 0;
  if (tool === 'verification_runner') return ['test', 'typecheck', 'lint', 'build'].includes(String(params.kind));
  if (tool === 'image_prompt_compiler') return typeof params.prompt === 'string' && params.prompt.trim().length > 0;
  if (tool === 'document_generator') {
    return (typeof params.title === 'string' && params.title.trim().length > 0)
      || (typeof params.content === 'string' && params.content.trim().length > 0);
  }
  if (tool === 'code_interpreter') {
    if (params.mode === 'provided-code') return typeof params.code === 'string' && params.code.trim().length > 0;
    if (params.mode === 'generate') return typeof params.instruction === 'string' && params.instruction.trim().length > 0;
    return typeof params.code === 'string' && params.code.trim().length > 0;
  }
  return tool === 'repository_explorer';
}

function hasExecutableSteps(plan: AgentPlan): boolean {
  return plan.steps.length > 0 && plan.steps.every((step) => hasExecutableParams(step.toolName, step.params));
}

// Attachment intake (file-input foundation F3, design §1.3, §2.2).
// The limits repeat the server's numbers (agentAttachmentRecord.ts)
// instead of importing them: that module is server-side, and this
// screen runs in the browser. The server re-checks every limit (and
// the secret screening) on upload, so these local checks only spare
// the round trip — a file over a limit is refused whole, with the
// numbers shown, never truncated into compliance (design §4.3). The
// kind rule mirrors the chat's isTextLike, with tsv named explicitly
// as the design requires for the agent side.
const MAX_AGENT_ATTACHMENT_FILE_CHARS = 200_000;
const MAX_AGENT_ATTACHMENT_FILES = 10;
const MAX_AGENT_ATTACHMENT_TOTAL_CHARS = 500_000;
const AGENT_ATTACHMENT_TEXT_EXTENSIONS = /\.(txt|csv|tsv|md|json)$/i;

function isAgentAttachmentTextLike(file: File): boolean {
  return file.type.startsWith('text/')
    || file.type === 'application/json'
    || AGENT_ATTACHMENT_TEXT_EXTENSIONS.test(file.name);
}

type AgentAttachmentChip = { name: string; charCount: number };

export function catStateForPhase(phase: Phase, checkingCapability: boolean, ready: boolean): OriginCatStateKind {
  if (checkingCapability) return 'thinking';
  if (!ready) return 'sorry';
  if (phase === 'planning') return 'thinking';
  if (phase === 'awaiting_approval') return 'waiting';
  if (phase === 'executing') return 'working';
  if (phase === 'completed') return 'done';
  if (phase === 'failed') return 'sorry';
  if (phase === 'held') return 'waiting';
  if (phase === 'recorded') return 'working';
  return 'sleep';
}

function checkpointStatusLabel(status: string): string {
  if (status === 'completed') return '完了';
  if (status === 'self_fixed') return '修正済み';
  if (status === 'rolled_back') return '巻き戻し済み';
  return '保存済み';
}

/** 保存した結果の日時表記（タスクボードと同じ M/D HH:mm 形式）。 */
function formatSavedResultDate(createdAt: number): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * 保存した結果の見出し。結果本文の最初の行（Markdown の見出し記号は
 * 外す）をそのまま使う。本文が JSON のときは生データを出さず null。
 */
function artifactHeadline(artifact: string): string | null {
  const trimmed = artifact.trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return null;
  for (const rawLine of trimmed.split('\n')) {
    const line = rawLine.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
    if (line) return line.length > 60 ? `${line.slice(0, 60)}…` : line;
  }
  return null;
}

/**
 * 保存時に依頼文から作る見出し。依頼文を1行に整え、長すぎる場合は
 * artifactHeadline と同じ60字で省略する。依頼文が空なら持たせない
 * （undefined を返し、表示は従来の導出に落ちる）。
 */
function savedResultTitle(goal: string): string | undefined {
  const line = goal.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

/**
 * 調査結果の見出しを、調査の中身から作る（週次品質検査 2026-11-30
 * 欠陥#3：題名の無い調査記録が全て「調査の結果」になり区別でき
 * なかった）。出典の先頭の題名が「何を調べたか」を最も具体的に
 * 示すため、それを60字で整えて使う。出典が無い・題名が空の
 * 調査では作れないため null を返し、呼び出し側が固定文に落とす。
 */
function researchHeadline(sources: readonly { title: string }[]): string | null {
  for (const source of sources) {
    const line = source.title.replace(/\s+/g, ' ').replace(/\*\*/g, '').trim();
    if (line) return line.length > 60 ? `${line.slice(0, 60)}…` : line;
  }
  return null;
}

/**
 * 保存した結果1件の表示内容。状態語だけが並ばないよう、結果の中身
 * から分かる「何の結果か・いつ・成果物」を一対一に組み立てる。
 * 記録に無い項目は作らず、行ごと省く（捏造しない）。
 * 見出しは、保存時に依頼文から作った題名があればそれを使い、
 * 無い記録（旧形式）は本文からの導出に落ちる。調査結果は出典の
 * 題名から導出し、「調査の結果」の同一タイトルにしない。
 */
function savedResultView(item: CheckpointState): { title: string; meta: string; status: string } {
  const research = parseAgentResearchArtifact(item.artifact);
  const storedTitle = typeof item.title === 'string' ? item.title.trim() : '';
  const title = storedTitle
    || (research ? researchHeadline(research.sources) ?? '調査の結果' : artifactHeadline(item.artifact) ?? '作業の結果');
  const meta = [
    formatSavedResultDate(item.createdAt),
    ...(research ? [`出典${research.sources.length}件`] : []),
    ...(item.mutation?.path ? [item.mutation.path] : []),
  ].filter(Boolean).join(' · ');
  return { title, meta, status: checkpointStatusLabel(item.status) };
}

// 作業結果欄の初期値。実際の結果が入るまでは、この文字列との一致で
// 「まだ結果が無い」空状態を判定する（結果として保存されることはない）。
const ARTIFACT_PLACEHOLDER = '終わると、結果がここに表示されます。';

function phaseLabel(phase: Phase): string {
  if (phase === 'planning') return '計画を作っています';
  if (phase === 'awaiting_approval') return '計画の承認待ち';
  if (phase === 'executing') return '実行しています';
  if (phase === 'completed') return '完了';
  if (phase === 'failed') return '止まりました';
  if (phase === 'held') return '保留中';
  if (phase === 'recorded') return '実行中';
  // 何が待機しているのかを明記する（週次品質検査 2026-11-30 欠陥#3：
  // 「待機中」だけでは何の待機か分からない）。
  return '新しい依頼を待っています';
}

/**
 * 計画の見出しに出す状態文（Q17-04、週次品質検査 2026-11-30 の
 * 公開後検査で実測）。計画の節は実行中も表示され続けるため、
 * 見出しの文も段階に合わせる。以前は「まだ実行していません ·
 * 承認待ち」が固定で、実行中に横の状態表示（実行しています）と
 * 矛盾していた。承認待ちの文が正しいのは承認待ちの間だけ。
 */
function planStatusBadge(phase: Phase): { text: string; className: string } {
  if (phase === 'executing' || phase === 'recorded') {
    return { text: '実行しています', className: 'text-sm font-bold text-origin-success' };
  }
  if (phase === 'completed') return { text: '実行が終わりました', className: 'text-sm font-bold text-origin-muted' };
  if (phase === 'failed') return { text: '実行が止まりました', className: 'text-sm font-bold text-origin-muted' };
  if (phase === 'held') return { text: '実行は保留中です', className: 'text-sm font-bold text-origin-muted' };
  return { text: 'まだ実行していません · 承認待ち', className: 'text-sm font-bold text-origin-warning' };
}

export default function AgentWorkspaceView({ initialGoal = '', onGoalChange, onOpenSettings, language = 'ja' }: {
  /** ホーム文・前回の下書きの引き継ぎ（UI/UX P0）。シェルが保持する。 */
  initialGoal?: string;
  onGoalChange?: (goal: string) => void;
  /** 「これまでの作業」の権限なし表示からの「設定を開く」導線（Q6-05）。 */
  onOpenSettings?: (section?: 'coding' | 'admin') => void;
  language?: 'ja' | 'en';
} = {}) {
  // 表示文言はUI言語に従う（外部監査 2026-12-11）。画面の枠組み
  // （見出し・ラベル・主要ボタン）を対象とし、実行ログ本文の
  // 多言語化は別途の全面対応に残す。
  const ja = language !== 'en';
  const [goal, setGoalState] = useState(() => initialGoal.trim().slice(0, 4000));
  // 編集のたびにシェルへ書き戻し、画面を離れても下書きが消えない
  // ようにする。上書き確認で置き換えた場合（initialGoal の変化）も
  // ここで反映する。
  const setGoal = (value: string) => { setGoalState(value); onGoalChange?.(value); };
  useEffect(() => { setGoalState((current) => (current === initialGoal ? current : initialGoal)); }, [initialGoal]);
  const [capability, setCapability] = useState<AgentCapability | null>(null);
  const [checkingCapability, setCheckingCapability] = useState(true);
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  // The task board keeps the most recent plan's binding even after the
  // plan itself is approved or discarded, so delegated work stays
  // visible on the agent screen (the board is the screen's showcase).
  const [boardPlanToken, setBoardPlanToken] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [log, setLog] = useState<string[]>([]);
  // Live view (PR-L2): the run being watched in the 「いまの作業」
  // panel, and the latest run view fed by the drive's progress
  // callback (then by polling once driving hands over at the caps).
  const [liveSession, setLiveSession] = useState<LiveSession | null>(null);
  const [liveRunView, setLiveRunView] = useState<AgentRunView | null>(null);
  const [artifact, setArtifact] = useState(ARTIFACT_PLACEHOLDER);
  const [checkpoints, setCheckpoints] = useState<CheckpointState[]>([]);
  const [restoring, setRestoring] = useState(true);
  // Attachment intake state (F3, design §1.3): the set id and upload
  // token are capabilities and live in memory only — never persisted
  // (the plan token, by contrast, is stored encrypted on-device for
  // plan retention, adjudication 2026-11-29; the attachment token is
  // not part of that design). The chips carry names and counts;
  // file bodies are read at selection time, uploaded, and not kept.
  const [attachmentFiles, setAttachmentFiles] = useState<AgentAttachmentChip[]>([]);
  const [attachmentSetId, setAttachmentSetId] = useState<string | null>(null);
  const [attachmentUploadToken, setAttachmentUploadToken] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // 状態確認は時間上限つきで数え直せる形にする（デザイン是正バッチ6、
  // 切り分け案1）。コード画面（CodingJobWorkspaceV14）の状態確認と
  // 同値（10秒）・同型に揃える。最新の確認だけが状態を書き換える。
  const capabilityCheckRef = useRef<AbortController | null>(null);
  const checkCapability = useCallback(() => {
    capabilityCheckRef.current?.abort();
    const controller = new AbortController();
    capabilityCheckRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), AGENT_STATUS_CHECK_TIMEOUT_MS);
    setCheckingCapability(true);
    void fetch('/api/agent/v3/status', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json() as Partial<AgentCapability>;
        if (!response.ok) throw new Error('AGENT_STATUS_UNAVAILABLE');
        if (capabilityCheckRef.current !== controller) return;
        setCapability({
          ready: data.ready === true,
          approvalSigningConfigured: data.approvalSigningConfigured === true,
          replayProtectionConfigured: data.replayProtectionConfigured === true,
          browserApprovalEnabled: data.browserApprovalEnabled === true,
          attachmentsEnabled: data.attachmentsEnabled === true,
          freeOnly: data.freeOnly === true,
          costUsd: typeof data.costUsd === 'number' ? data.costUsd : -1,
          paidFallbackEnabled: data.paidFallbackEnabled === true,
        });
      })
      .catch(() => { if (capabilityCheckRef.current === controller) setCapability(null); })
      .finally(() => { window.clearTimeout(timeoutId); if (capabilityCheckRef.current === controller) setCheckingCapability(false); });
  }, []);

  useEffect(() => {
    checkCapability();
    return () => { capabilityCheckRef.current?.abort(); capabilityCheckRef.current = null; };
  }, [checkCapability]);

  useEffect(() => {
    let mounted = true;
    void loadSharedCheckpoints()
      .then((restored) => { if (mounted) setCheckpoints(restored); })
      .catch(() => { if (mounted) setLog((current) => [...current, '端末内の実行履歴を読み込めませんでした。']); })
      .finally(() => { if (mounted) setRestoring(false); });
    return () => {
      mounted = false;
      abortRef.current?.abort();
    };
  }, []);

  // Plan retention (adjudication 2026-11-29): when the URL
  // addresses a plan, restore the stored body as the
  // awaiting-approval plan — without re-planning. A plan whose
  // capability has lapsed, or whose steps' input hashes no
  // longer match (the inputs changed under it), is discarded
  // with the reason shown, never silently revived.
  useEffect(() => {
    const planId = readAgentPlanIdFromUrl();
    if (!planId) return undefined;
    let mounted = true;
    void loadAgentPlanFromIndexedDB()
      .then((stored) => {
        if (!mounted) return;
        if (!stored || stored.planId !== planId) {
          writeAgentPlanIdToUrl(null);
          return;
        }
        const decision = evaluateStoredAgentPlanRestore(stored, Date.now());
        const stepsValid = isAgentTool(stored.selectedTool)
          && stored.steps.every((step) => isAgentTool(step.toolName));
        if (decision.kind === 'restore' && stepsValid) {
          setPlan({
            runId: stored.planId,
            planToken: stored.planToken,
            expiresAt: stored.expiresAt,
            selectedTool: stored.selectedTool as AgentTool,
            params: stored.params,
            steps: stored.steps.map((step) => ({ toolName: step.toolName as AgentTool, params: step.params })),
            goal: stored.goal,
            plan: stored.plan,
            attachments: stored.attachments,
          });
          setBoardPlanToken(stored.planToken);
          if (!initialGoal.trim()) setGoal(stored.goal);
          setPhase('awaiting_approval');
          setLog((current) => [...current, '承認待ちの計画を復元しました。内容を確認して承認してください。']);
          return;
        }
        void clearAgentPlanFromIndexedDB();
        writeAgentPlanIdToUrl(null);
        setLog((current) => [...current, decision.kind === 'expired'
          ? '保存されていた計画は承認期限が切れていたため破棄しました。新しい計画を作成してください。'
          : '保存されていた計画は入力が変わっていたため破棄しました。新しい計画を作成してください。']);
      })
      .catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  const persistCheckpoint = useCallback(async (checkpoint: CheckpointState) => {
    setCheckpoints((current) => [...current.filter((item) => item.checkpointId !== checkpoint.checkpointId), checkpoint].sort((a, b) => a.createdAt - b.createdAt));
    try {
      await saveCheckpointToIndexedDB(checkpoint);
      // The task board below merges the on-device saves into
      // 「これまでの作業」 (audit 2026-12-07); announce the save so a
      // completion appears there immediately, matching what the log
      // line above the board tells the user.
      invalidateSharedCheckpoints();
      window.dispatchEvent(new Event('origin-agent-checkpoint-saved'));
    }
    catch { setLog((current) => [...current, '結果はこの画面では利用できますが、端末への保存を確認できませんでした。']); }
  }, []);

  // Live view (PR-L2, design §5.1): once this screen's driving stops
  // at the caps ('recorded') while the run continues, keep the panel
  // current by re-reading the run every few seconds. Polling runs
  // only while the panel is on screen, the last known state is
  // non-terminal, and this screen is no longer driving; it stops on
  // unmount, on a new plan, and when the run reaches a terminal state.
  useEffect(() => {
    if (!liveSession || phase !== 'recorded' || !liveRunView) return undefined;
    if (AGENT_RUN_TERMINAL_STATUSES.has(liveRunView.status)) return undefined;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void fetchAgentRunView(liveSession.runId, liveSession.auth, controller.signal)
        .then((view) => { if (view && !controller.signal.aborted) setLiveRunView(view); })
        .catch(() => undefined);
    }, AGENT_RUN_LIVE_POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [liveSession, phase, liveRunView]);

  // 「いまの作業」シート／ヘッダー常駐オリンへの要約の共有（PR-β）。
  // 駆動やポーリングの結果（liveRunView）が変わるたびに、平易な
  // ステップタイトルと進み具合だけを共有ストアへ書く。実行系の
  // 挙動には一切影響しない（書き込み専用の副作用）。
  // 計画の全ステップ（タイトル＋状態）も一緒に載せる：「いまの
  // 作業を表示」が開くカードが、現在のステップ1行ではなく実際の
  // 進捗（計画のステップ列と各状態）を見せられるようにするため。
  useEffect(() => {
    if (!liveSession) return;
    const steps = liveSession.steps;
    const total = steps.length;
    const stateAt = (index: number) => liveRunView?.stepsState.find((item) => item.id === `task-${index + 1}`) ?? liveRunView?.stepsState[index];
    const runningIndex = steps.findIndex((_, index) => stateAt(index)?.status === 'running');
    const completedCount = steps.filter((_, index) => stateAt(index)?.status === 'completed').length;
    const runStatus = liveRunView?.status ?? null;
    const terminal = runStatus !== null && AGENT_RUN_TERMINAL_STATUSES.has(runStatus);
    const active = !terminal && (phase === 'executing' || phase === 'recorded' || runningIndex >= 0);
    const currentIndex = runningIndex >= 0 ? runningIndex : Math.min(completedCount, Math.max(0, total - 1));
    const toStepStatus = (status: string | undefined): AgentActivityStepStatus => (status === 'running' || status === 'completed' || status === 'failed' || status === 'blocked' ? status : 'queued');
    reportAgentActivity({
      active,
      outcome: terminal ? (runStatus === 'completed' ? 'completed' : 'failed') : active ? 'running' : null,
      stepTitle: total > 0 ? toolLabel(steps[currentIndex].toolName) : null,
      currentStep: total > 0 ? currentIndex + 1 : 0,
      totalSteps: total,
      steps: steps.map((step, index) => ({ title: toolLabel(step.toolName), status: toStepStatus(stateAt(index)?.status) })),
      updatedAt: Date.now(),
    });
  }, [liveSession, phase, liveRunView]);

  // Attachment intake (F3, design §1.3): read each selected file as
  // text on this device, screen it (file name + body, the same
  // detector chat uses — a hit means the file never leaves the
  // device), check the limits with the numbers attached, then upload
  // it into the set (creating the set on first use). The server
  // repeats every check; its refusals map onto the same plain
  // wording. One file's refusal stops the batch at that file — files
  // already uploaded stay attached and are listed as chips.
  const addAttachmentFiles = useCallback(async (selected: File[]) => {
    if (selected.length === 0 || attachmentBusy || plan) return;
    setAttachmentBusy(true);
    setAttachmentError(null);
    try {
      let setId = attachmentSetId;
      let token = attachmentUploadToken;
      let chips = attachmentFiles;
      for (const file of selected) {
        if (!isAgentAttachmentTextLike(file)) {
          setAttachmentError(`「${file.name}」はテキスト形式のファイルではないため、添付できません。`);
          break;
        }
        const text = await file.text();
        if (text.length > MAX_AGENT_ATTACHMENT_FILE_CHARS) {
          setAttachmentError(`「${file.name}」は${text.length.toLocaleString()}文字で、上限の${MAX_AGENT_ATTACHMENT_FILE_CHARS.toLocaleString()}文字を${(text.length - MAX_AGENT_ATTACHMENT_FILE_CHARS).toLocaleString()}文字超えています。`);
          break;
        }
        if (chips.length >= MAX_AGENT_ATTACHMENT_FILES) {
          setAttachmentError(`添付できるのは${MAX_AGENT_ATTACHMENT_FILES}件までです。`);
          break;
        }
        const totalChars = chips.reduce((sum, chip) => sum + chip.charCount, 0);
        if (totalChars + text.length > MAX_AGENT_ATTACHMENT_TOTAL_CHARS) {
          setAttachmentError(`添付データの合計が上限の${MAX_AGENT_ATTACHMENT_TOTAL_CHARS.toLocaleString()}文字を超えます（「${file.name}」を加えると${(totalChars + text.length).toLocaleString()}文字になります）。`);
          break;
        }
        if (detectSensitiveInput(`${file.name}\n${text}`).containsSensitiveInput) {
          setAttachmentError(`「${file.name}」には、パスワードや個人情報が含まれる可能性があるため、添付できません。`);
          break;
        }
        if (!setId || !token) {
          const createResponse = await fetch('/api/agent/v3/attachment-sets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-store',
            body: JSON.stringify({}),
          });
          const created = await createResponse.json() as { attachmentSetId?: string; uploadToken?: string; code?: string };
          if (!createResponse.ok || typeof created.attachmentSetId !== 'string' || typeof created.uploadToken !== 'string') {
            throw new Error(created.code ?? 'AGENT_ATTACHMENT_CREATE_FAILED');
          }
          setId = created.attachmentSetId;
          token = created.uploadToken;
          setAttachmentSetId(setId);
          setAttachmentUploadToken(token);
        }
        const addResponse = await fetch(`/api/agent/v3/attachment-sets/${encodeURIComponent(setId)}/files`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-agent-attachment-token': token },
          cache: 'no-store',
          body: JSON.stringify({ name: file.name, mediaType: file.type || undefined, contentText: text }),
        });
        const added = await addResponse.json() as { ok?: boolean; code?: string };
        if (!addResponse.ok || added.ok !== true) {
          if (added.code === 'AGENT_ATTACHMENT_SECRET_CONTENT_BLOCKED') {
            setAttachmentError(`「${file.name}」には、パスワードや個人情報が含まれる可能性があるため、添付できません。`);
          } else if (added.code === 'AGENT_ATTACHMENT_FILE_TOO_LARGE') {
            setAttachmentError(`「${file.name}」は上限の${MAX_AGENT_ATTACHMENT_FILE_CHARS.toLocaleString()}文字を超えているため、添付できません。`);
          } else if (added.code === 'AGENT_ATTACHMENT_KIND_UNSUPPORTED') {
            setAttachmentError(`「${file.name}」はテキスト形式のファイルではないため、添付できません。`);
          } else {
            setAttachmentError(`「${file.name}」を添付できませんでした。`);
          }
          break;
        }
        chips = [...chips, { name: file.name, charCount: text.length }];
        setAttachmentFiles(chips);
      }
    } catch {
      setAttachmentError('添付データを用意できませんでした。少し待ってから、もう一度お試しください。');
    } finally {
      setAttachmentBusy(false);
    }
  }, [attachmentBusy, attachmentFiles, attachmentSetId, attachmentUploadToken, plan]);

  // 「添付を取り消す」(design §2.3): the set is deleted on the server
  // immediately, not just hidden here. Files are removed as a set —
  // there is no per-file removal — and the chips say so. Best-effort:
  // even if the delete request fails, an unclaimed set expires on its
  // own within 24 hours.
  const removeAttachments = useCallback(async () => {
    const setId = attachmentSetId;
    const token = attachmentUploadToken;
    setAttachmentFiles([]);
    setAttachmentSetId(null);
    setAttachmentUploadToken(null);
    setAttachmentError(null);
    if (attachmentInputRef.current) attachmentInputRef.current.value = '';
    if (setId && token) {
      await fetch(`/api/agent/v3/attachment-sets/${encodeURIComponent(setId)}`, {
        method: 'DELETE',
        headers: { 'x-agent-attachment-token': token },
        cache: 'no-store',
      }).catch(() => undefined);
    }
  }, [attachmentSetId, attachmentUploadToken]);

  const requestPlan = useCallback(async () => {
    const trimmed = goal.trim();
    const planCapable = capability?.ready === true || capability?.browserApprovalEnabled === true;
    if (!trimmed || phase === 'planning' || phase === 'executing' || !planCapable) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPlan(null);
    setLiveSession(null);
    setLiveRunView(null);
    setPhase('planning');
    setLog(['実行計画を作っています。']);
    setArtifact('計画を作成しています…');
    // A plan-time refusal the user can act on must not collapse
    // into the generic "could not create a plan" line: the status
    // and code decide the plain-language reason (see
    // agentPlanFailureMessage), kept here so the catch block can
    // show it instead.
    let planFailureReason: string | undefined;
    try {
      const response = await fetch('/api/agent/v3/plan', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // The upload token is the ownership proof for the set being
          // bound into this plan (design §1.2); without a set, the
          // request is exactly the one this screen has always sent.
          ...(attachmentSetId && attachmentUploadToken ? { 'x-agent-attachment-token': attachmentUploadToken } : {}),
        },
        cache: 'no-store',
        body: JSON.stringify({ goal: trimmed, ...(attachmentSetId ? { attachmentSetId } : {}) }),
        signal: controller.signal,
      });
      // A non-JSON body (an HTML error page from a stale deploy or
      // a proxy) is a server-side failure, not a bad request: keep
      // the status and say so instead of letting response.json()
      // throw into the generic line.
      let data: (Partial<AgentPlan> & { ok?: boolean; code?: string; limitKind?: string; steps?: Array<{ toolName?: unknown; params?: unknown }>; attachments?: unknown }) | null = null;
      try {
        data = await response.json() as typeof data;
      } catch {
        planFailureReason = agentPlanFailureMessage(response.status, 'AGENT_PLAN_NON_JSON_RESPONSE');
        throw new Error('AGENT_PLAN_NON_JSON_RESPONSE');
      }
      if (!data || typeof data !== 'object' || !response.ok || data.ok !== true || typeof data.runId !== 'string' || typeof data.planToken !== 'string' || !Array.isArray(data.plan) || !isAgentTool(data.selectedTool) || !data.params || typeof data.params !== 'object' || Array.isArray(data.params)) {
        planFailureReason = agentPlanFailureMessage(
          response.status,
          data && typeof data.code === 'string' ? data.code : response.ok ? 'AGENT_PLAN_INVALID_RESPONSE' : undefined,
          data && typeof data.limitKind === 'string' ? data.limitKind : undefined,
        );
        throw new Error(data && typeof data.code === 'string' ? data.code : 'AGENT_PLAN_FAILED');
      }
      const parsedSteps: AgentToolStep[] = Array.isArray(data.steps)
        ? data.steps
          .filter((step): step is { toolName: AgentTool; params: Record<string, unknown> } => Boolean(step) && isAgentTool(step.toolName) && Boolean(step.params) && typeof step.params === 'object' && !Array.isArray(step.params))
          .map((step) => ({ toolName: step.toolName, params: step.params }))
        : [];
      const next: AgentPlan = {
        runId: data.runId,
        planToken: data.planToken,
        expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : '',
        selectedTool: data.selectedTool,
        params: data.params as Record<string, unknown>,
        steps: parsedSteps.length > 0 ? parsedSteps : [{ toolName: data.selectedTool, params: data.params as Record<string, unknown> }],
        goal: trimmed,
        plan: data.plan.filter((step): step is AgentPlanStep => Boolean(step) && typeof step.id === 'string' && typeof step.title === 'string').slice(0, 12),
        attachments: parsePlanAttachments(data.attachments),
      };
      setPlan(next);
      setBoardPlanToken(next.planToken);
      setPhase('awaiting_approval');
      // Plan retention (adjudication 2026-11-29): the plan body
      // is stored on-device (encrypted, like the checkpoints)
      // and its id rides the URL, so leaving this screen no
      // longer destroys an unapproved plan. A failed save never
      // blocks the plan itself — the in-memory copy still works
      // for this session exactly as before.
      writeAgentPlanIdToUrl(next.runId);
      void saveAgentPlanToIndexedDB(buildStoredAgentPlan(next, Date.now())).catch(() => undefined);
      // The plan itself is shown once, in the plan section on the left
      // (steps, work summary, attachment line, approval actions). The
      // right-hand panel is for results only, so while approval is
      // pending it goes back to the empty-results state instead of
      // repeating the plan as a document.
      setArtifact(ARTIFACT_PLACEHOLDER);
      setLog((current) => [...current, '計画を作成しました。まだ作業は始めていません。']);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setPhase('failed');
        setLog((current) => [...current, planFailureReason ?? '通信に失敗しました。接続をご確認のうえ、もう一度お試しください。']);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [attachmentSetId, attachmentUploadToken, capability?.browserApprovalEnabled, capability?.ready, goal, phase]);

  const approveAndExecute = useCallback(async () => {
    if (!plan || phase !== 'awaiting_approval') return;
    // Two approval modes: with an operator credential the admin endpoint is
    // used; without one, the browser approval endpoint authorizes the exact
    // plan from this same-origin session after the explicit approve action.
    const credential = getSessionCredential('admin').trim();
    if (plan.expiresAt && Date.parse(plan.expiresAt) <= Date.now()) {
      setPlan(null);
      setPhase('failed');
      // The stored copy is dead with the capability: clear it
      // so a later visit does not restore a lapsed plan.
      void clearAgentPlanFromIndexedDB();
      writeAgentPlanIdToUrl(null);
      setLog((current) => [...current, '計画の承認期限が切れました。新しい計画を作成してください。']);
      return;
    }

    if (!hasExecutableSteps(plan)) {
      setPhase('failed');
      setLog((current) => [...current, '計画のステップに必要な指定が不足しているため、承認前に停止しました。']);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setPhase('executing');
    setLog((current) => [...current, `承認対象: ${plan.steps.map((step) => toolLabel(step.toolName)).join(' → ')}`, credential ? '実行前の安全確認をしています。' : 'このブラウザで承認し、実行前の安全確認をしています。']);
    // Single-step plans keep the legacy {toolName, params} wire shape; the
    // server canonicalizes both shapes to the same signed operation.
    const operationBody = plan.steps.length === 1
      ? { toolName: plan.steps[0].toolName, params: plan.steps[0].params }
      : { steps: plan.steps };
    try {
      const approvalResponse = await fetch(credential ? '/api/agent/v3/approval' : '/api/agent/v3/browser-approval', {
        method: 'POST',
        headers: credential ? authorizationHeaders(credential) : { 'Content-Type': 'application/json', ...ownerCsrfHeaders(await fetchOwnerCsrfToken()) },
        cache: 'no-store',
        body: JSON.stringify({
          runId: plan.runId,
          planToken: plan.planToken,
          ...operationBody,
          ...(credential ? {} : { confirm: true }),
        }),
        signal: controller.signal,
      });
      const approval = await approvalResponse.json() as { ok?: boolean; approvalToken?: string; code?: string };
      if (!approvalResponse.ok || approval.ok !== true || typeof approval.approvalToken !== 'string') {
        throw new Error(approval.code ?? 'AGENT_APPROVAL_FAILED');
      }

      // Both approval modes (PR-D2 browser, PR-D3 operator; wiring
      // design §4.1/§4.4): the approved plan is recorded as a durable
      // run first and then driven from here, replacing the stateless
      // /execute call. Only the owner binding differs — the plan token
      // in the body for the browser, the Bearer credential for the
      // operator; the creation body and the drive are identical. If
      // the record cannot be created, nothing executes — there is no
      // fallback (design §4.6).
      const runAuth: AgentRunAuth = credential
        ? { kind: 'operator', credential }
        : { kind: 'browser', planToken: plan.planToken };
      const creation = await createAgentRunRecord(
        {
          runId: plan.runId,
          goal: plan.goal,
          planToken: plan.planToken,
          steps: plan.steps,
          // The claim bridge's proof of set ownership (F3): the
          // server re-binds the browser-owned set to this run as it
          // claims it. Operator-created sets already share the run's
          // binding, so for them the token is simply never needed.
          ...(plan.attachments && attachmentUploadToken ? { attachmentUploadToken } : {}),
        },
        approval.approvalToken,
        runAuth,
        controller.signal,
      );
      if (creation === 'store_unavailable') {
        setPhase('failed');
        setArtifact('実行は始めていません。作業の記録が使えないため、止まりました。');
        setLog((current) => [...current, '作業の記録が使えないため、止まりました。実行は始めていません。']);
        return;
      }
      // The plan is consumed: the durable run owns the work
      // now, so the stored awaiting-approval copy and its URL
      // address are cleared (the board keeps its own binding).
      void clearAgentPlanFromIndexedDB();
      writeAgentPlanIdToUrl(null);
      if (plan.attachments) {
        // The set now belongs to the recorded run (claimed at
        // creation); this screen's upload capability has done its
        // job and is dropped, so a later plan starts from a fresh set.
        setAttachmentFiles([]);
        setAttachmentSetId(null);
        setAttachmentUploadToken(null);
        setAttachmentError(null);
        if (attachmentInputRef.current) attachmentInputRef.current.value = '';
      }
      setLog((current) => [...current, '実行を記録しました。進み具合は下の「これまでの作業」にも表示されます。']);
      // Live view (PR-L2): from here the 「いまの作業」 panel follows
      // this run. Driving uses the small per-advance budget so each
      // advance returns after a step or two, and every response's run
      // view is fed into the panel as it arrives (design §5.1).
      setLiveSession({ runId: plan.runId, steps: plan.steps, auth: runAuth });
      setLiveRunView(null);
      let lastRunView: AgentRunView | null = null;
      const outcome = await driveAgentRun(plan.runId, runAuth, controller.signal, {
        budgetMs: AGENT_RUN_SMALL_ADVANCE_BUDGET_MS,
        onProgress: (view) => { if (view.runId === plan.runId) { lastRunView = view; setLiveRunView(view); } },
      });
      if (outcome.kind === 'completed') {
        setArtifact(outcome.artifact ?? '実行が完了しました。');
        if (outcome.artifact) await persistCheckpoint(localRunCheckpoint(plan.runId, outcome.artifact, savedResultTitle(plan.goal)));
        setPhase('completed');
        // 部分成功台帳シャドウ（既定OFF、?agentLedger=preview のみ）:
        // 報告文と台帳の矛盾を検出して記録・表示するだけ。書き換え・遮断はしない。
        const shadow = shadowAuditAgentReport({
          enabled: agentPartialLedgerEnabled(),
          steps: plan.steps.map((step, index) => {
            const state = lastRunView?.stepsState.find((item) => item.id === `task-${index + 1}`) ?? lastRunView?.stepsState[index];
            const finishedAt = state?.liveDetail?.finishedAt;
            return {
              id: `task-${index + 1}`,
              title: toolLabel(step.toolName),
              status: state?.status === 'completed' ? 'done' : (state?.status ?? 'not-run'),
              ...(typeof finishedAt === 'number' ? { evidence: `finishedAt:${finishedAt}` } : {}),
            };
          }),
          reportText: `${outcome.artifact ?? '実行が完了しました。'}\n作業の実行と確認が完了しました。`,
        });
        setLog((current) => [...current, '作業の実行と確認が完了しました。', outcome.artifact ? '結果を端末内に保存しました。' : '', ...(shadow?.note ? [shadow.note] : [])]);
        setPlan(null);
        return;
      }
      if (outcome.kind === 'held') {
        setPhase('held');
        setArtifact('実行は保留中です。無料枠が回復したら、下の「これまでの作業」から再開できます。');
        setLog((current) => [...current, '無料枠の上限に達したため、実行を保留にしました。記録は残っているので、下の「これまでの作業」から再開できます。']);
        setPlan(null);
        return;
      }
      if (outcome.kind === 'recorded') {
        setPhase('recorded');
        setArtifact('実行は記録され、続いています。この画面での見守りはここまでです。進み具合は下の「これまでの作業」で確認できます。');
        setLog((current) => [...current, '実行は記録済みで続行しています。進み具合は下の「これまでの作業」で確認できます。']);
        setPlan(null);
        return;
      }
      if (outcome.kind === 'store_unavailable') {
        setPhase('failed');
        setArtifact('作業の記録が使えなくなったため、止まりました。記録の状態は下の「これまでの作業」で確認できます。');
        setLog((current) => [...current, '作業の記録が使えなくなったため、止まりました。']);
        return;
      }
      // outcome.kind === 'failed': the server's reason code stays off
      // screen; the log line is the plain-language mapping (design §4.6).
      console.error('Agent run failed:', outcome.code ?? 'AGENT_RUN_FAILED');
      setPhase('failed');
      setLog((current) => [...current, '実行が完了できませんでした。下の「これまでの作業」も確認してください。']);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setPhase('failed');
        setLog((current) => [...current, '処理を完了できませんでした。設定や依頼内容をご確認のうえ、もう一度お試しください。']);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [attachmentUploadToken, persistCheckpoint, phase, plan]);

  const resetPlan = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPlan(null);
    setLiveSession(null);
    setLiveRunView(null);
    setPhase('idle');
    setLog((current) => [...current, '計画を最初に戻しました。承認されていない操作は実行していません。']);
  };

  const restoreLocalCheckpoint = (checkpoint: CheckpointState) => {
    setArtifact(checkpoint.artifact);
    setLog((current) => [...current, 'この端末に保存した結果を表示しました（サーバー側の状態は変わりません）。']);
  };

  const ready = (capability?.ready === true || capability?.browserApprovalEnabled === true)
    && capability.freeOnly === true
    && capability.costUsd === 0
    && capability.paidFallbackEnabled === false;
  const plannedParamsReady = plan ? hasExecutableSteps(plan) : false;
  // A research-final run delivers its artifact as a sources JSON
  // string; show it as source cards instead of raw JSON (PR-L2).
  const researchArtifact = useMemo(() => parseAgentResearchArtifact(artifact), [artifact]);
  // A research-final run whose result body was composed (answer
  // composition, 2026-12-09) delivers an answer envelope instead: the
  // composed body is the main display and the sources sit below it
  // as the evidence.
  const answerArtifact = useMemo(() => parseAgentAnswerArtifact(artifact), [artifact]);

  // 実況パネルのオリンは、実行中ステップがウェブ調査のときは専用の
  // 「調べている」状態にし、成果物を作るステップ（文書・ファイル・
  // 画像の下ごしらえ）のときは「作っている」状態にする（working
  // からの分離、動きの作り直し第1段 PR-β／第2段 2026-11-18）。
  // それ以外は従来のフェーズ連動のまま。
  const livePanelCatState: OriginCatStateKind = (() => {
    if (liveSession && liveRunView) {
      const runningIndex = liveSession.steps.findIndex((_, index) => {
        const state = liveRunView.stepsState.find((item) => item.id === `task-${index + 1}`) ?? liveRunView.stepsState[index];
        return state?.status === 'running';
      });
      if (runningIndex >= 0 && liveSession.steps[runningIndex]?.toolName === 'web_search_grounding') return 'searching';
      if (runningIndex >= 0 && ['document_generator', 'file_writer', 'image_prompt_compiler'].includes(liveSession.steps[runningIndex]?.toolName ?? '')) return 'making';
    }
    return catStateForPhase(phase, checkingCapability, ready);
  })();

  // 「実行計画を作る」が押せない理由は、状態ごとにボタンの近くへ
  // 出す（週次品質検査 2026-11-30 欠陥#3：以前は未入力のときだけ
  // 理由があり、実行中・計画表示中・使えないときは無言でグレーに
  // なっていた）。押せる状態では null（理由は出さない）。
  const planButtonDisabled = !ready || !goal.trim() || Boolean(plan) || phase === 'planning' || phase === 'executing';
  const planButtonHint: string | null = !planButtonDisabled
    ? null
    : checkingCapability
      ? 'エージェントが利用できるか確認しています。確認が終わると押せます。'
      : !ready
        ? '今はエージェントが使えないため押せません。上の「もう一度確認する」で確認し直せます。'
        : plan
          ? '計画が表示されています。作り直すときは「計画をやめる」を押してください。'
          : phase === 'planning'
            ? '計画を作っています。終わるまでお待ちください。'
            : phase === 'executing'
              ? '実行中です。終わるまで新しい計画は作れません。'
              : '「任せたいこと」を書くと、このボタンを押せます。';
  const planBadge = planStatusBadge(phase);

  return <section className="flex min-h-full flex-col bg-origin-paper p-3 text-origin-ink md:p-5" aria-label={ja ? AGENT_GUIDE_COPY.heading.ja : AGENT_GUIDE_COPY.heading.en}>
    <div className="mx-auto grid w-full max-w-[var(--content-wide)] items-start gap-4 lg:grid-cols-[minmax(300px,0.85fr)_minmax(0,1.35fr)]">
      <aside className="origin-workspace rounded-2xl p-4">
        {/* 見出しの三重重なり解消（UI/UX評価 2026-11-25）：ワークスペース
            ヘッダーにも「エージェント」があり、眉見出しまで同じ語を
            重ねると見出しが3段に積み上がる。眉見出しは置かず、
            見出しは「オリンにおまかせ」の1本にする。 */}
        <h1 className="text-xl font-bold">{ja ? AGENT_GUIDE_COPY.heading.ja : AGENT_GUIDE_COPY.heading.en}</h1>
        {/* 説明の常時表示（2026-12-16 オーナー依頼）：何ができるかと
            承認前に作業を始めないことを見出し直下に置き、詳細手順は
            「使い方」の折りたたみ（既存の details 作法）に分ける。
            文言の正本は agentGuideCopy。 */}
        <p className="mt-1 text-sm leading-6 text-origin-muted">{ja ? AGENT_GUIDE_COPY.intro.ja : AGENT_GUIDE_COPY.intro.en}</p>
        <details className="mt-2 border-t border-origin-border pt-1 text-sm">
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">{ja ? AGENT_GUIDE_COPY.usageTitle.ja : AGENT_GUIDE_COPY.usageTitle.en}</summary>
          <ol className="space-y-1 leading-6 text-origin-muted">
            {(ja ? AGENT_GUIDE_COPY.usageSteps.ja : AGENT_GUIDE_COPY.usageSteps.en).map((step) => <li key={step}>{step}</li>)}
          </ol>
          <ul className="mt-2 space-y-1 leading-6 text-origin-muted">
            {(ja ? AGENT_GUIDE_COPY.usageNotes.ja : AGENT_GUIDE_COPY.usageNotes.en).map((note) => <li key={note}>・{note}</li>)}
          </ul>
        </details>

        {/* 例チップ3件（2026-12-16 ガイド）：タップで入力欄へ入るだけ。
            即送信・即計画作成はしない。 */}
        <div className="mt-4 flex flex-wrap gap-2" aria-label={ja ? '依頼の例' : 'Example requests'}>
          {(ja ? AGENT_GUIDE_COPY.exampleChips.ja : AGENT_GUIDE_COPY.exampleChips.en).map((chip) => (
            <button key={chip} type="button" onClick={() => setGoal(goal.trim() && goal.trim() !== chip ? `${goal.trimEnd()}\n${chip}` : chip)}
              disabled={phase === 'planning' || Boolean(plan) || phase === 'executing'}
              className="origin-secondary-button min-h-11 rounded-full px-3 py-2 text-left text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
              {chip}
            </button>
          ))}
        </div>

        <label htmlFor="agent-goal" className="mt-4 block text-sm font-bold">{ja ? '任せたいこと' : 'What to delegate'}</label>
        <OriginComposer autoResize={{ min: 112, max: 176 }} id="agent-goal" value={goal} onChange={(event) => setGoal(event.target.value)} maxLength={4000}
          disabled={phase === 'planning' || Boolean(plan) || phase === 'executing'}
          placeholder={ja ? '例：このテーマを調べて要点をまとめ、文書案を作ってください' : 'Example: Research this topic, summarize the key points, and draft a document'}
          className="mt-2 min-h-28 w-full resize-none rounded-xl border border-origin-border bg-origin-surface p-3 text-sm leading-6 outline-none focus:ring-2 focus:ring-origin-brand disabled:cursor-not-allowed disabled:opacity-70" />

        {capability?.attachmentsEnabled && <div className="mt-3">
          <span className="block text-sm font-bold">{ja ? '添付データ' : 'Attached data'}</span>
          <p className="mt-1 text-sm leading-5 text-origin-muted">作業に使うデータを添付できます。テキスト形式のファイルを{MAX_AGENT_ATTACHMENT_FILES}件まで、合計{MAX_AGENT_ATTACHMENT_TOTAL_CHARS.toLocaleString()}文字まで。添付したデータも、計画の承認の対象になります。</p>
          <input ref={attachmentInputRef} type="file" multiple accept=".txt,.csv,.tsv,.md,.json,text/*" className="hidden" aria-label={ja ? '添付ファイルを選ぶ' : 'Choose files to attach'}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []);
              event.target.value = '';
              void addAttachmentFiles(selected);
            }} />
          <button type="button" onClick={() => attachmentInputRef.current?.click()}
            disabled={Boolean(plan) || phase === 'planning' || phase === 'executing' || attachmentBusy}
            className="origin-secondary-button mt-2 min-h-11 px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
            {attachmentBusy ? (ja ? '添付しています…' : 'Attaching…') : (ja ? 'ファイルを選ぶ' : 'Choose files')}
          </button>
          {attachmentFiles.length > 0 && <>
            <ul className="mt-2 flex flex-wrap gap-2" aria-label={ja ? '添付したファイル' : 'Attached files'}>
              {attachmentFiles.map((file, index) => <li key={`${file.name}-${index}`} className="flex items-center gap-1 rounded-full border border-origin-border bg-origin-surface py-1 pl-3 pr-1 text-[13px] font-semibold">
                <span>{file.name}（{file.charCount.toLocaleString()}文字）</span>
                <button type="button" onClick={() => void removeAttachments()} aria-label={ja ? '添付を取り消す' : 'Remove attachments'}
                  disabled={Boolean(plan) || phase === 'planning' || phase === 'executing'}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-origin-muted disabled:cursor-not-allowed disabled:opacity-50"><X aria-hidden="true" size={14} /></button>
              </li>)}
            </ul>
            <p className="mt-1 text-sm leading-5 text-origin-muted">{ja ? '取り消すと、添付したファイルはすべて削除されます。' : 'Removing deletes all attached files.'}</p>
          </>}
          {attachmentError && <p role="alert" className="mt-2 text-[13px] font-semibold leading-5 text-origin-warning">{attachmentError}</p>}
        </div>}

        {/* 「何を頼めるか」（週次品質検査 2026-11-30 欠陥#3）：能力の
            一覧と、そのまま依頼文に使える例文。能力の正本は
            orinFeatureCatalog のエージェント案内。例文ボタンは
            依頼文へ例を入れるところまで（送信はしない）。 */}
        <details aria-label={ja ? '何を頼めるか' : 'What you can ask'} className="mt-4">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">{ja ? '何を頼めるか（例を見る）' : 'What you can ask (see examples)'}</summary>
          <ul className="mt-2 space-y-3">
            {buildAgentCapabilityGuide().map((item) => (
              <li key={item.id}>
                <p className="text-sm font-semibold">{ja ? item.name.ja : item.name.en}</p>
                <p className="mt-0.5 text-sm leading-5 text-origin-muted">{ja ? item.description.ja : item.description.en}</p>
                {item.requiresAttachments && !capability?.attachmentsEnabled && (
                  <p className="mt-0.5 text-sm leading-5 text-origin-muted">{ja ? 'ファイル添付が使えるときに使えます。' : 'Available when file attachments are enabled.'}</p>
                )}
                <button type="button" onClick={() => setGoal(goal.trim() && goal.trim() !== item.example.ja ? `${goal.trimEnd()}\n${item.example.ja}` : item.example.ja)}
                  disabled={phase === 'planning' || Boolean(plan) || phase === 'executing'}
                  className="origin-secondary-button mt-1 min-h-11 w-full px-3 py-2 text-left text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
                  {ja ? `タップして入力：${item.example.ja}` : `Tap to fill: ${item.example.en}`}
                </button>
              </li>
            ))}
          </ul>
        </details>

        {/* 状態の二重表示の解消（デザイン是正バッチ9、D5、2026-11-27）：
            使えるかどうかは左の文が一度だけ言い、右の文は「いまの
            段階」（待機中・実行中など）だけを出す。以前は使えない
            ときに「エージェントは今は使えません」と「利用できません」
            が同じ行に並び、確認中も「確認しています…」と「確認中」が
            重なっていた。段階は使えるときにしか存在しないため、
            右の文は ready のときだけ描く。 */}
        <div role="status" aria-busy={checkingCapability} className="mt-3 flex items-center justify-between gap-3 text-[13px]">
          <span className="flex items-center gap-2 text-origin-muted">{checkingCapability && <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />}{checkingCapability ? (ja ? 'エージェントが利用できるか確認しています…' : 'Checking whether the agent is available…') : ready ? (ja ? 'エージェントを利用できます' : 'The agent is available') : (ja ? 'エージェントは今は使えません' : 'The agent is not available right now')}</span>
          <span className="flex items-center gap-2">
            <MarosukePresence state={catStateForPhase(phase, checkingCapability, ready)} size={40} />
            {ready && (
              <span className="font-bold text-origin-success">
                {phaseLabel(phase)}
              </span>
            )}
          </span>
        </div>
        {/* 確認が失敗・時間切れのときは、再読み込み以外の回復手段として
            その場で確認し直せるボタンを出す（同上、案1）。 */}
        {!checkingCapability && !ready && (
          <button type="button" onClick={checkCapability} className="origin-secondary-button mt-2 min-h-11 px-3 text-sm font-semibold">{ja ? 'もう一度確認する' : 'Check again'}</button>
        )}

        <button type="button" onClick={() => void requestPlan()} disabled={planButtonDisabled}
          {...(planButtonHint ? { 'aria-describedby': 'agent-plan-button-hint' } : {})}
          className="origin-primary-button mt-3 min-h-11 w-full rounded-xl px-4 font-bold disabled:cursor-not-allowed">
          {phase === 'planning' ? (ja ? '計画を作っています…' : 'Making a plan…') : (ja ? '実行計画を作る' : 'Make a plan')}
        </button>
        {/* External evaluation fix (2026-11-25): with the service
            ready but nothing written yet, the status row said
            「利用できます」 while this button stayed unpressable
            with no visible reason. The hint names the one missing
            step, directly under the button it belongs to. Extended
            2026-11-30 (weekly inspection defect #3): every disabled
            state names its reason here, not only the empty goal. */}
        {planButtonHint && (
          <p id="agent-plan-button-hint" className="mt-2 text-sm leading-5 text-origin-muted">{planButtonHint}</p>
        )}

        {plan && <section className="mt-4 rounded-xl border border-origin-border p-3" aria-label="実行計画">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">{ja ? '実行の流れ' : 'How it runs'}</h2>
            <span className={planBadge.className}>{planBadge.text}</span>
          </div>
          <ol className="mt-2 space-y-2 text-sm">{plan.plan.map((step, index) => <li key={step.id} className="flex gap-2">
            <span aria-hidden="true" className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-origin-brand-soft text-sm font-bold text-origin-brand">{index + 1}</span>
            <span>{step.title}</span>
          </li>)}</ol>

          <p className="mt-4 block text-sm font-bold text-origin-muted">行う作業</p>
          <div aria-label="行う作業" className="mt-1 min-h-11 w-full rounded-xl border border-origin-border bg-origin-surface-muted px-3 py-3 text-sm font-semibold">
            {plan.steps.map((step) => toolLabel(step.toolName)).join(' → ')}
          </div>
          {plan.attachments && <p className="mt-2 text-sm leading-5 text-origin-muted">添付データ: {plan.attachments.fileCount}件（{plan.attachments.files.map((file) => file.name).join('、')}、合計{plan.attachments.totalChars.toLocaleString()}文字）。このデータも承認の対象です。</p>}
          <p className="mt-1 text-sm leading-5 text-origin-muted">承認すると、上に表示された作業だけを行います。内容を変えたいときは、計画をやめて作り直してください。</p>
          {!plannedParamsReady && <p role="alert" className="mt-2 text-[13px] font-semibold leading-5 text-origin-warning">場所や対象など、必要な情報が足りません。依頼文に足して、計画を作り直してください。</p>}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void approveAndExecute()} disabled={phase !== 'awaiting_approval' || !plannedParamsReady}
              className="origin-primary-button min-h-11 rounded-xl px-3 text-sm font-bold">
              承認して実行
            </button>
            <button type="button" onClick={resetPlan} className="origin-secondary-button min-h-11 px-3 text-sm font-semibold">計画をやめる</button>
          </div>
        </section>}

        {/* 空の実行履歴の枠は出さない（デザイン是正バッチ9、D5、
            2026-11-27）：以前は記録が無い間も「進み具合はここに
            表示されます。」の枠が常駐し、下の「これまでの作業」が
            説明する進み具合の置き場所と重なっていた。枠は最初の
            記録が出た時点で現れる。 */}
        {log.length > 0 && (
          <div className="mt-4 max-h-36 overflow-auto rounded-xl border border-origin-border bg-origin-surface p-3 text-sm leading-5 text-origin-muted" aria-label="実行履歴">
            {log.filter(Boolean).map((line, index) => <div key={`${index}-${line}`}>{line}</div>)}
          </div>
        )}
      </aside>

      <main className="origin-workspace overflow-hidden rounded-2xl">
        {liveSession && <div className="border-b border-origin-border">
          <AgentLivePanel
            steps={liveSession.steps}
            runView={liveRunView}
            statusHint={phase === 'completed' ? 'completed' : phase === 'failed' ? 'failed' : phase === 'held' ? 'held' : 'active'}
            catState={livePanelCatState}
            language={language}
          />
        </div>}
        <div className="flex items-center justify-between gap-3 border-b border-origin-border px-4 py-3">
          <div><h2 className="font-bold">{ja ? '作業結果' : 'Result'}</h2></div>
        </div>
        <div className="max-h-[60dvh] overflow-auto p-5">
          {answerArtifact
            ? <div>
                <h3 className="m-0 text-base font-bold">{answerArtifact.title}</h3>
                <div className="mt-2"><FormattedMarkdown text={answerArtifact.body} /></div>
                {answerArtifact.sources.length > 0 && <div className="mt-5"><AgentResearchSourceCards sources={answerArtifact.sources} language={language} /></div>}
              </div>
            : researchArtifact
            ? <div>
                {researchArtifact.resultKind === 'evidence-only' && <p className="mb-3 text-sm leading-6 text-origin-muted">{ja ? '答えの文章を作成できなかったため、集めた出典のみを表示しています。出典は根拠資料であり、答えそのものではありません。' : 'The answer text could not be composed, so only the collected sources are shown. Sources are evidence, not the answer itself.'}</p>}
                <AgentResearchSourceCards sources={researchArtifact.sources} language={language} />
              </div>
            : artifact === ARTIFACT_PLACEHOLDER && !liveSession && (phase === 'idle' || phase === 'awaiting_approval')
              ? <div>
                  <p className="text-sm font-bold">まだ結果はありません</p>
                  {/* 進め方の説明は左カラムの導入文に一本化する
                      （UI/UX評価 2026-11-25：同じ説明が左カラム本文・
                      ここの手順リスト・保存結果の説明と3系統に
                      重なっていた）。ここは結果の置き場所だけを示す。 */}
                  <p className="mt-1 text-sm leading-6 text-origin-muted">作業が終わると、結果がここに表示されます。</p>
                </div>
              : <FormattedMarkdown text={artifact} />}
        </div>

        <section className="border-t border-origin-border p-4">
          <h3 className="text-sm font-bold">この端末に保存した結果</h3>
          {restoring ? <p className="mt-2 text-[13px] text-origin-muted">読み込み中…</p> : checkpoints.length === 0
            ? <p className="mt-2 text-[13px] text-origin-muted">終わった作業の結果がここに保存されます。選ぶと、上の欄に表示されます。</p>
            : <>
              <p className="mt-1 text-[13px] text-origin-muted">選ぶと、上の欄に表示されます。</p>
              <ul className="mt-2 space-y-2">{checkpoints.slice().reverse().slice(0, 8).map((item) => {
                const view = savedResultView(item);
                return <li key={item.checkpointId}>
                  <button type="button" onClick={() => restoreLocalCheckpoint(item)}
                    className="origin-secondary-button flex min-h-11 w-full items-start justify-between gap-3 px-3 py-2 text-left">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{view.title}</span>
                      {view.meta && <span className="mt-0.5 block truncate text-[13px] text-origin-muted">{view.meta}</span>}
                    </span>
                    <span className="shrink-0 text-[13px] font-bold">{view.status}</span>
                  </button>
                </li>;
              })}</ul>
            </>}
        </section>
      </main>
    </div>

    <div className="mx-auto mt-4 w-full max-w-[var(--content-wide)]">
      <AgentTaskBoard browserPlanToken={boardPlanToken} onOpenSettings={onOpenSettings} />
    </div>
  </section>;
}

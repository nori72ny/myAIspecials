import React, { useCallback, useEffect, useRef, useState } from 'react';
import OriginAgentActionProgressV31 from './personal/OriginAgentActionProgressV31';
import OriginCodingWorkspaceV31 from './personal/OriginCodingWorkspaceV31';
import { getSessionCredential, useSessionCredential } from '../security/sessionCredentials';
import OriginComposer from './OriginComposer';

// 状態確認の時間上限（デザイン是正バッチ6、切り分け案1）。応答が
// 滞留しても「確認中」のまま固まらず、上限で「今は利用できません」
// へ倒して再試行できるようにする。エージェント画面
// （AgentWorkspaceView）の状態確認と同値・同型に揃える。
export const STATUS_CHECK_TIMEOUT_MS = 10_000;

export type CodingJobStatus = 'queued' | 'leased' | 'running' | 'repairing' | 'verified' | 'blocked' | 'failed' | 'cancelled';
type ResultDetailsState = 'pending' | 'available' | 'unavailable' | 'not_applicable';
type CodingJobAuthorizationMode = 'coding-operator' | 'legacy-agent-compat' | 'unconfigured';

type CodingJobRecord = {
  jobId: string;
  targetKey: string;
  status: CodingJobStatus;
  attempt: number;
  version: number;
  cancelRequested: boolean;
  resultCode: string | null;
  changedPaths: string[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
};

type CodingJobResult = {
  schemaVersion: 1;
  sessionStatus: 'verified' | 'blocked' | 'repair_limit';
  repairRounds: number;
  diffs: Array<{
    path: string;
    kind: 'modified' | 'created';
    before: string | null;
    after: string | null;
    beforeTruncated: boolean;
    afterTruncated: boolean;
    previewAvailable: boolean;
  }>;
  verificationChecks: Array<{
    kind: 'typecheck' | 'lint' | 'test' | 'build';
    ok: boolean;
    exitCode: number | null;
    timedOut: boolean;
    attempt: number;
  }>;
  freeOnly: true;
  costUsd: 0;
  gitPublished: false;
  deployed: false;
};

type JobResponse = {
  ok?: boolean;
  code?: string;
  job?: CodingJobRecord;
  result?: CodingJobResult | null;
  resultDetailsState?: ResultDetailsState;
};

/** The non-streaming /api/chat reply shape the keyless draft reads:
 * `content` carries the answer text (the answer envelope's `answer`
 * is the fallback). Only the text is used — no credential is ever
 * attached to this call. */
type ChatDraftResponse = {
  content?: unknown;
  answer?: { answer?: unknown };
};

function chatDraftText(data: ChatDraftResponse | null): string {
  if (!data) return '';
  if (typeof data.content === 'string') return data.content;
  if (data.answer && typeof data.answer.answer === 'string') return data.answer.answer;
  return '';
}

type CapabilityResponse = {
  ok?: boolean;
  ready?: boolean;
  controlPlaneReady?: boolean;
  databaseReady?: boolean;
  storeConfigured?: boolean;
  resultStoreConfigured?: boolean;
  storeReady?: boolean;
  resultStoreReady?: boolean;
  authorizationReady?: boolean;
  ownerBindingReady?: boolean;
  dataKeyReady?: boolean;
  cryptoReady?: boolean;
  dispatchReady?: boolean;
  workerEnabled?: boolean;
  resultDetailsReady?: boolean;
  authorizationMode?: CodingJobAuthorizationMode;
  authorizationScope?: string;
  freeOnly?: boolean;
  costUsd?: number;
  gitPublished?: boolean;
  deployed?: boolean;
};

const ACTIVE = new Set<CodingJobStatus>(['queued', 'leased', 'running', 'repairing']);
const STATUS_LABELS: Record<CodingJobStatus, string> = {
  queued: '受け付けました',
  leased: '準備中',
  running: 'コードを作成・変更中',
  repairing: '直しています',
  verified: '終わりました（確認済み）',
  blocked: '止まりました',
  failed: '失敗しました',
  cancelled: '取り消しました',
};
const STATUS_DETAILS: Record<CodingJobStatus, string> = {
  queued: '受け付けました。始まるまでお待ちください。',
  leased: '始める準備をしています。',
  running: 'コードを確認しながら、作成・変更しています。終わるまでお待ちください。',
  repairing: '確認で見つかった問題を直しています。',
  verified: '終わりました。変更したファイルと確認結果は下で見られます。',
  blocked: '必要な条件がそろわず、止まりました。できた確認だけを表示します。',
  failed: '途中で失敗しました。終わっていない作業を完了とは表示しません。',
  cancelled: '取り消しました。取り消す前にどこまで進んだかは、ここだけでは分かりません。',
};

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  CODING_JOB_AUTHENTICATION_REQUIRED: '実行キーが入力されていません。設定の「コード実行」から入力してください。',
  CODING_JOB_DISPATCH_TOKEN_INVALID: '作業を始めるための設定を確認できなかったため、開始できませんでした。時間をおいて、もう一度お試しください。',
  CODING_JOB_DISPATCH_PERMISSION_DENIED: '作業を始められませんでした。時間をおいて、もう一度お試しください。',
  CODING_JOB_DISPATCH_WORKFLOW_INACCESSIBLE: '作業を始められませんでした。時間をおいて、もう一度お試しください。',
  CODING_JOB_DISPATCH_REF_INVALID: '作業を始められませんでした。時間をおいて、もう一度お試しください。',
  CODING_JOB_DISPATCH_RATE_LIMITED: '利用が集中しているため、今は始められません。時間をおいてお試しください。',
  CODING_JOB_DISPATCH_UNAVAILABLE: '開始できたか確認できませんでした。二重に始めないため、自動ではもう一度送っていません。',
  CODING_JOB_DISPATCH_REJECTED: '作業を始められませんでした。時間をおいて、もう一度お試しください。',
  CODING_UI_CREATE_UNAVAILABLE: '通信が途切れたため、受け付けられたか確認できませんでした。二重送信を避けるため、自動ではもう一度送っていません。',
  CODING_UI_STATUS_UNAVAILABLE: '最新の状態を取得できませんでした。表示しているのは、最後に取得できた内容です。',
  CODING_UI_CANCEL_UNAVAILABLE: '取り消せたか確認できませんでした。止まっていない場合があります。',
  CODING_DRAFT_UNAVAILABLE: '下書きを作れませんでした。時間をおいて、もう一度お試しください。',
};

function ErrorNotice({ code }: { code: string }) {
  return <div role="alert" className="mt-4 rounded-xl border border-origin-danger/50 bg-origin-danger/10 p-3 text-[13px] leading-5 text-origin-danger">
    <p className="font-semibold">{ERROR_MESSAGES[code] ?? '処理を完了できませんでした。サポート用コードを表示しています。'}</p>
    <details className="mt-2"><summary className="min-h-11 cursor-pointer py-3 font-semibold">サポート用コード</summary><p className="mb-1">問い合わせるときは、このコードもお伝えください。</p><code className="block break-all">{code}</code></details>
  </div>;
}

function safeCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^CODING_[A-Z0-9_]{1,120}$/.test(value) ? value : fallback;
}

async function jsonBody(response: Response): Promise<JobResponse> {
  try { return await response.json() as JobResponse; }
  catch { return { ok: false, code: 'CODING_UI_INVALID_RESPONSE' }; }
}

function authHeaders(credential: string): HeadersInit {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` };
}

function formatTime(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
}

function StatusBadge({ status, cancelRequested }: { status: CodingJobStatus; cancelRequested: boolean }) {
  const terminal = !ACTIVE.has(status);
  const tone = status === 'verified'
    ? 'border-origin-success bg-origin-success/10 text-origin-success'
    : status === 'blocked' || status === 'failed'
      ? 'border-origin-danger/50 bg-origin-danger/10 text-origin-danger'
      : status === 'cancelled' || cancelRequested
        ? 'border-origin-warning/50 bg-origin-warning/10 text-origin-warning'
        : 'border-origin-brand-border bg-origin-brand-soft text-origin-brand';
  return <span className={`inline-flex items-center rounded-full border px-3 py-1 text-[13px] font-bold ${tone}`}>
    {!terminal && !cancelRequested && <span className="mr-2 inline-block h-2 w-2 animate-pulse rounded-full bg-current" aria-hidden="true" />}
    {cancelRequested && ACTIVE.has(status) ? '取り消しています' : STATUS_LABELS[status]}
  </span>;
}

type CodingJobWorkspaceV14Props = { initialGoal?: string; onOpenSettings?: (section?: 'coding') => void; onGoalChange?: (goal: string) => void; language?: 'ja' | 'en' };

export default function CodingJobWorkspaceV14({ initialGoal, onOpenSettings, onGoalChange, language = 'ja' }: CodingJobWorkspaceV14Props) {
  // 表示文言はUI言語に従う（外部監査 2026-12-11）。画面の枠組み
  // （見出し・ラベル・主要ボタン）を対象とし、状態説明文の
  // 多言語化は別途の全面対応に残す。
  const ja = language !== 'en';
  const [goal, setGoal] = useState(() => initialGoal?.trim().slice(0, 4000) ?? '');
  // 下書き保持（UIUX 状態保持 2026-11-27）：未送信の依頼文はシェル
  // （PersonalEditionApp）が保持するのがこのアプリの流儀で、チャットの
  // 未送信下書きもシェルにマウントされたままの状態として残る。この画面は
  // 遷移でアンマウントされるため、離れる時に最新の依頼文をシェルへ
  // 書き戻し、戻ったときに initialGoal として復元されるようにする。
  // 端末ストレージへの保存はしない（従来どおり）。
  const goalRef = useRef(goal);
  useEffect(() => { goalRef.current = goal; }, [goal]);
  const onGoalChangeRef = useRef(onGoalChange);
  useEffect(() => { onGoalChangeRef.current = onGoalChange; }, [onGoalChange]);
  useEffect(() => () => { onGoalChangeRef.current?.(goalRef.current); }, []);
  // 上書き確認で置き換えた引き継ぎ文（initialGoal の変化）を反映する
  // （UI/UX P0）。編集中の自分の変更は goalRef と一致するため戻らない。
  useEffect(() => {
    if (initialGoal !== undefined && initialGoal !== goalRef.current) setGoal(initialGoal.trim().slice(0, 4000));
  }, [initialGoal]);
  const [capability, setCapability] = useState<CapabilityResponse | null>(null);
  const [job, setJob] = useState<CodingJobRecord | null>(null);
  const [result, setResult] = useState<CodingJobResult | null>(null);
  const [resultState, setResultState] = useState<ResultDetailsState>('pending');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Keyless draft (code separation, 2026-12-07): the draft is written
  // through the same keyless chat generation route the chat screen
  // uses. It is never executed, and the caption below the result says
  // so explicitly. The draft never carries the session credential —
  // the fetch below sets no Authorization header by construction —
  // and it never clears the goal, so the same text can then be sent
  // as an execution job.
  const [draft, setDraft] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [checkingCapability, setCheckingCapability] = useState(true);
  const credentialRef = useRef('');
  const mountedRef = useRef(true);
  const requestEpochRef = useRef(0);
  const latestVersionRef = useRef(0);
  const currentJobIdRef = useRef('');
  const refreshInFlightRef = useRef(false);

  const capabilityCheckRef = useRef<AbortController | null>(null);
  // 状態確認は時間上限つきで数え直せる形にする（同上、案1）。最新の
  // 確認だけが状態を書き換える（古い確認の失敗で新しい確認を潰さない）。
  const checkCapability = useCallback(() => {
    capabilityCheckRef.current?.abort();
    const controller = new AbortController();
    capabilityCheckRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), STATUS_CHECK_TIMEOUT_MS);
    setCheckingCapability(true);
    void fetch('/api/coding/v1.4/status', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('CODING_UI_STATUS_UNAVAILABLE');
        const data = await response.json() as CapabilityResponse;
        if (!data || data.ok !== true) throw new Error('CODING_UI_INVALID_RESPONSE');
        if (mountedRef.current && capabilityCheckRef.current === controller) setCapability(data);
      })
      .catch(() => { if (mountedRef.current && capabilityCheckRef.current === controller) setCapability({ ok: false, ready: false, resultDetailsReady: false, authorizationMode: 'unconfigured' }); })
      .finally(() => { window.clearTimeout(timeoutId); if (mountedRef.current && capabilityCheckRef.current === controller) setCheckingCapability(false); });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    checkCapability();
    return () => {
      mountedRef.current = false;
      credentialRef.current = '';
      requestEpochRef.current += 1;
      currentJobIdRef.current = '';
      latestVersionRef.current = 0;
      capabilityCheckRef.current?.abort();
    };
  }, [checkCapability]);

  const capabilityDetailInFlightRef = useRef(false);
  const refreshCapabilityDetail = useCallback((credential: string) => {
    // The status endpoint discloses its configuration breakdown only to an
    // operator-authenticated request; the mount-time fetch is anonymous and
    // yields readiness alone. When the operator opens the detailed
    // information area with a credential at hand, refresh the capability
    // with it so the diagnostics panel and authorization notices can
    // render from the full detail. Operation flows never trigger this.
    if (!credential || capabilityDetailInFlightRef.current) return;
    capabilityDetailInFlightRef.current = true;
    void fetch('/api/coding/v1.4/status', { headers: authHeaders(credential) })
      .then(async response => {
        if (!response.ok) return;
        const data = await response.json() as CapabilityResponse;
        if (!data || data.ok !== true) return;
        if (mountedRef.current) setCapability(data);
      })
      .catch(() => undefined)
      .finally(() => { capabilityDetailInFlightRef.current = false; });
  }, []);

  const handleCapabilityDetailToggle = (open: boolean) => {
    if (!open || capability?.authorizationMode !== undefined) return;
    const credential = credentialRef.current || getSessionCredential('coding').trim();
    if (credential) refreshCapabilityDetail(credential);
  };

  const applyResponse = useCallback((data: JobResponse, epoch: number) => {
    if (epoch !== requestEpochRef.current) return;
    if (data.job) {
      const sameJob = currentJobIdRef.current === data.job.jobId;
      if (sameJob && data.job.version < latestVersionRef.current) return;
      currentJobIdRef.current = data.job.jobId;
      latestVersionRef.current = data.job.version;
      setJob(data.job);
      if (!ACTIVE.has(data.job.status)) credentialRef.current = '';
    }
    setResult(data.result ?? null);
    setResultState(data.resultDetailsState ?? 'pending');
  }, []);

  const loadJob = useCallback(async (jobId: string, credential: string, epoch: number) => {
    const response = await fetch(`/api/coding/v1.4/jobs/${encodeURIComponent(jobId)}`, { headers: authHeaders(credential) });
    const data = await jsonBody(response);
    if (epoch !== requestEpochRef.current || currentJobIdRef.current !== jobId) return false;
    if (!response.ok || !data.ok || !data.job) {
      setError(safeCode(data.code, `CODING_UI_STATUS_${response.status}`));
      return false;
    }
    setError(null);
    applyResponse(data, epoch);
    return true;
  }, [applyResponse]);

  const refreshJob = useCallback(async (jobId: string) => {
    const credential = credentialRef.current;
    if (!credential || refreshInFlightRef.current || currentJobIdRef.current !== jobId) return;
    const epoch = requestEpochRef.current;
    refreshInFlightRef.current = true;
    try { await loadJob(jobId, credential, epoch); }
    catch { if (epoch === requestEpochRef.current) setError('CODING_UI_STATUS_UNAVAILABLE'); }
    finally { refreshInFlightRef.current = false; }
  }, [loadJob]);

  useEffect(() => {
    if (!job || !ACTIVE.has(job.status)) return;
    const timer = window.setInterval(() => { void refreshJob(job.jobId); }, 2500);
    return () => window.clearInterval(timer);
  }, [job?.jobId, job?.status, refreshJob]);

  const beginOperation = useCallback((credential: string, jobId = '') => {
    const epoch = requestEpochRef.current + 1;
    requestEpochRef.current = epoch;
    currentJobIdRef.current = jobId;
    latestVersionRef.current = 0;
    credentialRef.current = credential;
    setBusy(true);
    setError(null);
    setJob(null);
    setResult(null);
    setResultState('pending');
    return epoch;
  }, []);

  const createDraft = useCallback(async () => {
    const trimmedGoal = goal.trim();
    if (!trimmedGoal || draftBusy || busy || (job && ACTIVE.has(job.status))) return;
    setDraftBusy(true);
    setDraftError(null);
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: trimmedGoal }] }),
      });
      const data = await response.json().catch(() => null) as ChatDraftResponse | null;
      const text = chatDraftText(data);
      if (!response.ok || !text.trim()) { setDraftError('CODING_DRAFT_UNAVAILABLE'); return; }
      setDraft(text);
    } catch { setDraftError('CODING_DRAFT_UNAVAILABLE'); }
    finally { setDraftBusy(false); }
  }, [goal, draftBusy, busy, job]);

  const startJob = useCallback(async () => {
    const trimmedGoal = goal.trim();
    if (!trimmedGoal || busy || capability?.ready !== true) return;
    const credential = getSessionCredential('coding').trim();
    if (!credential) { setError('CODING_JOB_AUTHENTICATION_REQUIRED'); return; }
    const epoch = beginOperation(credential);
    try {
      const response = await fetch('/api/coding/v1.4/jobs', { method: 'POST', headers: authHeaders(credential), body: JSON.stringify({ goal: trimmedGoal, confirmRun: true }) });
      const data = await jsonBody(response);
      if (epoch !== requestEpochRef.current) return;
      if (!response.ok || !data.ok || !data.job) { credentialRef.current = ''; setError(safeCode(data.code, `CODING_UI_CREATE_${response.status}`)); return; }
      currentJobIdRef.current = data.job.jobId;
      applyResponse(data, epoch);
      // 送信が受理された時点で下書きは消費済みのため空にする（チャットが
      // 送信時に入力欄を空にするのと同じ流儀）。失敗時は依頼文を
      // 残し、直して送り直せるようにする。
      setGoal('');
    } catch { if (epoch === requestEpochRef.current) { credentialRef.current = ''; setError('CODING_UI_CREATE_UNAVAILABLE'); } }
    finally { if (epoch === requestEpochRef.current) setBusy(false); }
  }, [applyResponse, beginOperation, busy, capability?.ready, goal]);

  const cancelJob = useCallback(async () => {
    if (!job || !ACTIVE.has(job.status) || job.cancelRequested || busy || !credentialRef.current || currentJobIdRef.current !== job.jobId) return;
    const epoch = requestEpochRef.current;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/coding/v1.4/jobs/${encodeURIComponent(job.jobId)}`, { method: 'DELETE', headers: authHeaders(credentialRef.current) });
      const data = await jsonBody(response);
      if (epoch !== requestEpochRef.current || currentJobIdRef.current !== job.jobId) return;
      if (!response.ok || !data.ok || !data.job) { setError(safeCode(data.code, `CODING_UI_CANCEL_${response.status}`)); return; }
      applyResponse(data, epoch);
    } catch { if (epoch === requestEpochRef.current) setError('CODING_UI_CANCEL_UNAVAILABLE'); }
    finally { if (epoch === requestEpochRef.current) setBusy(false); }
  }, [applyResponse, busy, job]);

  const ready = capability?.ready === true;
  const sessionCredential = useSessionCredential('coding');
  const hasCredential = sessionCredential.trim() !== '';
  const jobActive = Boolean(job && ACTIVE.has(job.status));
  // キー未入力のときは開始ボタンを無効化せず、押すと設定の「コード実行」
  // へ案内する（外部評価改修 PR-D、設計メモ項目3-a）。デザイン是正
  // バッチ6（切り分け案2）で、依頼文の有無にかかわらずキーなしの間は
  // 常時この形にする：初見（依頼文が空）の状態でも主ボタン自体が
  // 「次の一手」を示す。
  const promptForCredential = ready && !hasCredential && !busy && !jobActive;

  return <section className="flex min-h-full flex-col justify-center bg-origin-paper p-3 text-origin-ink md:p-5" aria-label={ja ? 'コード' : 'Code'}>
    <div className="mx-auto w-full max-w-[var(--content-wide)] space-y-4">
      <header className="flex items-start justify-between gap-3 px-1">
        <div>
          <h1 className="text-xl font-black">{ja ? 'コードを作る・直す' : 'Write and fix code'}</h1>
          <p className="mt-1 text-sm leading-6 text-origin-muted">{ja ? '作りたいものや直したいことを書いてください。下書きは実行キーなしで作れます。実際に作る・直す（実リポジトリへの変更と動作確認）には実行キーが必要です。' : 'Describe what you want to build or fix. Drafts need no execution key. Actually building or fixing (changing a real repository and verifying it) requires one.'}</p>
        </div>
        
      </header>

      <section className="origin-workspace rounded-2xl p-4">
        <label htmlFor="coding-goal" className="block text-sm font-bold">{ja ? '作りたいもの・直したいこと' : 'What to build or fix'}</label>
        <OriginComposer autoResize={{ min: 128, max: 176 }}
          id="coding-goal"
          value={goal}
          onChange={event => setGoal(event.target.value)}
          maxLength={4000}
          placeholder={ja ? '例：家計簿アプリを作ってください。金額を入力すると、月ごとの合計を表示したいです。' : 'Example: Build a household budget app that shows monthly totals for entered amounts.'}
          className="mt-2 min-h-32 w-full resize-none rounded-xl border border-origin-border bg-origin-surface p-3 text-sm leading-6 outline-none focus:ring-2 focus:ring-origin-brand"
        />
        <p className="mt-1 text-[13px] leading-5 text-origin-muted">{ja ? '新しいものを作る場合も、今あるコードを直す場合も、ここに書いてください。' : 'Write here whether you are building something new or fixing existing code.'}</p>
        <button type="button" onClick={() => setGoal(ja ? '家計簿アプリを作ってください。金額を入力すると、月ごとの合計を表示したいです。' : 'Build a household budget app that shows monthly totals for entered amounts.')}
          className="origin-secondary-button mt-2 min-h-11 w-full px-3 py-2 text-left text-[13px] font-semibold">
          {ja ? 'タップして例を入力：家計簿アプリ（月ごとの合計を表示）' : 'Tap to fill an example: household budget app'}
        </button>
        <div className="mt-1 text-right text-[13px] text-origin-muted">{goal.length}/4000</div>

        {/* Draft (code separation, 2026-12-07): keyless code writing.
            The draft is produced through the chat generation route and
            is never executed — the caption under the result says so.
            It does not depend on the coding worker's readiness, and it
            never touches the session credential. */}
        <div className="mt-3 border-t border-origin-border pt-3">
          <h2 className="text-sm font-black">{ja ? 'コードを書く（下書き）' : 'Write code (draft)'}</h2>
          <p className="mt-1 text-[13px] leading-5 text-origin-muted">{ja ? '実行キーは不要です。コードの下書きを作って表示します。実行はしません。' : 'No execution key needed. Creates and shows a code draft; nothing is run.'}</p>
          <button
            type="button"
            onClick={() => void createDraft()}
            disabled={draftBusy || busy || (job && ACTIVE.has(job.status)) || !goal.trim()}
            title={!goal.trim() ? (ja ? '作りたいもの・直したいことを入力してください' : 'Enter what to build or fix') : undefined}
            className={`${hasCredential ? 'origin-secondary-button' : 'origin-primary-button'} mt-2 inline-flex min-h-11 items-center px-4 text-sm font-bold disabled:cursor-not-allowed`}
          >
            {draftBusy ? (ja ? '下書きを作っています…' : 'Drafting…') : (ja ? '下書きを作る' : 'Create draft')}
          </button>
          {draftError && <ErrorNotice code={draftError} />}
          {draft && <section aria-label={ja ? '下書き' : 'Draft'} className="mt-3 rounded-xl border border-origin-border bg-origin-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black">{ja ? '下書き' : 'Draft'}</h3>
              <button type="button" onClick={() => setDraft(null)} className="inline-flex min-h-11 items-center px-3 text-[13px] font-semibold text-origin-muted">{ja ? '下書きを消す' : 'Clear draft'}</button>
            </div>
            <p className="mt-1 text-[13px] font-semibold leading-5">{ja ? '下書きです。実行して確認していません。' : 'This is a draft. It has not been run or verified.'}</p>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-origin-surface-muted p-3 text-[13px] leading-6">{draft}</pre>
          </section>}
        </div>

        {/* Execution: the job that changes the real repository and
            runs verification. This is the part the execution key
            guards, and the wording below says so — the key is for
            execution, never for writing the draft above. */}
        <div className="mt-3 border-t border-origin-border pt-3">
          <h2 className="text-sm font-black">{ja ? '実際に作る・直す' : 'Build or fix for real'}</h2>
          <p className="mt-1 text-[13px] leading-5 text-origin-muted">{ja ? '実リポジトリへの変更と動作確認を伴うため、実行キーが必要です。' : 'This changes a real repository and verifies it, so an execution key is required.'}</p>
        </div>

        <button
          type="button"
          onClick={() => { if (promptForCredential) { onOpenSettings?.('coding'); return; } void startJob(); }}
          disabled={busy || jobActive || !ready || (hasCredential && !goal.trim())}
          aria-describedby="coding-run-status"
          title={promptForCredential ? undefined : !ready ? '今は利用できないため、始められません' : jobActive ? '今の作業が終わるまで、新しい依頼は始められません' : hasCredential && !goal.trim() ? '作りたいもの・直したいことを入力してください' : undefined}
          className={`${promptForCredential ? 'origin-secondary-button' : 'origin-primary-button'} mt-3 min-h-11 w-full rounded-xl px-4 font-bold disabled:cursor-not-allowed`}
        >
          {busy ? (ja ? '始めています…' : 'Starting…') : job && ACTIVE.has(job.status) ? (ja ? '実行中' : 'Running') : promptForCredential ? (ja ? '実行キーを設定する' : 'Set the execution key') : (ja ? '作成・修正を始める' : 'Start building / fixing')}
        </button>

        <div id="coding-run-status" role="status" aria-busy={checkingCapability} className="mt-3 flex items-center gap-2 text-[13px]">{checkingCapability && <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />}
          <span className={ready && hasCredential ? 'font-bold text-origin-success' : 'text-origin-muted'}>{checkingCapability ? (ja ? '利用できるか確認しています…' : 'Checking availability…') : !ready ? (ja ? '今は利用できません' : 'Not available right now') : hasCredential ? (ja ? '利用できます' : 'Available') : (ja ? '実行するには、設定で実行キーを入れてください' : 'Enter an execution key in Settings to run')}</span>
        </div>
        {/* External evaluation fix (2026-11-25): the disabled start
            button no longer fades to opacity 0.5 — the class-level
            disabled recipe (--text-secondary on --bg-surface-muted,
            ~5.9:1) now stands on its own instead of washing out to
            a measured 2.16:1 — and when the only missing step is
            the request text itself, the reason is stated next to
            the availability line instead of living only in the
            button's title attribute. */}
        {ready && hasCredential && !goal.trim() && !busy && !(job && ACTIVE.has(job.status)) && (
          <p className="mt-1 text-[13px] leading-5 text-origin-muted">{ja ? '作りたいもの・直したいことを書くと始められます。' : 'Describe what to build or fix to get started.'}</p>
        )}
        {/* キーなしの理由は上の状態行に統合した（品質検査 Q6-14
            の是正、2026-11-28：同義の2行目を置かない）。キー入力の
            場所は下の案内行が担う。 */}

        {ready && !hasCredential && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] leading-5">
            <span className="text-origin-muted">{ja ? '実行キーは、設定の「コード実行」で入力します。' : 'Enter the execution key under Settings → Code execution.'}</span>
            <button type="button" onClick={() => onOpenSettings?.('coding')} className="origin-secondary-button inline-flex min-h-11 items-center px-3 text-sm font-semibold">{ja ? '設定を開く' : 'Open Settings'}</button>
          </div>
        )}

        <details className="mt-2 border-t border-origin-border pt-2 text-[13px]" onToggle={event => handleCapabilityDetailToggle(event.currentTarget.open)}>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">{ja ? '実行の詳しい情報' : 'Execution details'}</summary>
          <p className="leading-5 text-origin-muted">{ja ? '認証情報は端末に保存せず、実行中に必要な範囲だけで使います。' : 'Credentials are not stored on this device and are used only as needed during execution.'}</p>

          <div className="mt-3 rounded-xl border border-origin-border p-3">
            <div className="flex items-center justify-between gap-2"><span className="font-bold">{ja ? '実行環境' : 'Execution environment'}</span><span className={ready ? 'font-bold text-origin-success' : 'font-bold text-origin-warning'}>{checkingCapability ? (ja ? '確認中…' : 'Checking…') : ready ? (ja ? '準備できています' : 'Ready') : (ja ? '準備を確認できません' : 'Readiness unconfirmed')}</span></div>
          </div>
        </details>

        {!checkingCapability && !ready && <div role="status" className="mt-3 rounded-xl border border-origin-warning/50 bg-origin-warning/10 p-3 text-[13px] font-semibold leading-5 text-origin-warning"><p>{ja ? '今はコードの作成・変更を始められません。準備が整うまでお待ちください。' : 'Code creation and changes cannot start right now. Please wait until it is ready.'}</p><button type="button" onClick={checkCapability} className="origin-secondary-button mt-2 inline-flex min-h-11 items-center px-3 text-sm font-semibold">{ja ? 'もう一度確認する' : 'Check again'}</button></div>}
        {error && <ErrorNotice code={error} />}
      </section>

      {/* 空状態（デザイン評価 第3回 2026-11-17）：依頼がまだ無いときは、
          進み方を先に示して「何が起きるか」が分かるようにする。依頼が
          始まると、この枠は進み具合（OriginAgentActionProgressV31）に
          置き換わる。 */}
      {!job && <section className="rounded-2xl border border-origin-border bg-origin-surface/70 p-4" aria-label={ja ? '進み方' : 'How it proceeds'}>
        <h2 className="text-sm font-black">{ja ? '進み方' : 'How it proceeds'}</h2>
        <ol className="mt-2 grid gap-2 sm:grid-cols-5">
          {[
            ...(ja ? [
              ['計画', '何を作る・直すか確認'],
              ['作成・変更', 'コードを作成・変更'],
              ['確認', '確認と、必要な修正'],
              ['最終確認', '結果をまとめる'],
              ['結果表示', '結果と変更内容を表示'],
            ] : [
              ['Plan', 'Confirm what to build or fix'],
              ['Build / change', 'Create or change the code'],
              ['Verify', 'Check and fix as needed'],
              ['Final check', 'Summarize the result'],
              ['Result', 'Show the result and changes'],
            ]),
          ].map(([label, detail], index) => <li key={label} className="flex gap-2.5">
            {/* External evaluation fix (2026-11-25): the steps are a
                status display, not controls — the bordered card
                treatment made them read as buttons. A muted number
                disc (the step-list recipe, quieter than the agent
                plan's brand discs) carries the sequence instead. */}
            <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-origin-surface-muted text-[13px] font-black text-origin-muted">{index + 1}</span>
            <span>
              <span className="block text-[13px] font-black tracking-wide">{label}</span>
              <span className="mt-0.5 block text-[13px] leading-5 text-origin-muted">{detail}</span>
            </span>
          </li>)}
        </ol>
        {/* R6-4: the line must name the button as it actually reads
            right now. Without a key the main button says
            「実行キーを設定する」, not 「作成・修正を始める」
            (the canon name applies once the key is entered).
            Q9-02 (2026-11-28): the key-entry explanation itself is
            NOT repeated here — the start condition lives in the
            status line under the button and the place to enter the
            key lives in the guide row right below it; this closing
            line only names the button and where progress appears.
            P4 (週次品質検査 第2回 欠陥#4、2026-11-30): the button
            was renamed from 「実行キーを入力する」 to
            「実行キーを設定する」 — its handler opens the settings
            modal rather than accepting a key on this screen, so the
            old label contradicted the action. The no-key closing
            line now says what pressing it actually does (opens
            settings) instead of promising progress display. */}
        <p className="mt-3 text-[13px] leading-5 text-origin-muted">{promptForCredential
          ? (ja ? '「実行キーを設定する」を押すと設定が開きます。キーを入力すると、ここから作成・修正を始められます。' : 'Press “Set the execution key” to open Settings. Once the key is entered, you can start building or fixing here.')
          : (ja ? '上に書いて「作成・修正を始める」を押すと、進み具合と結果はここに表示されます。' : 'Write above and press “Start building / fixing”; progress and the result will appear here.')}</p>
      </section>}

      {job && <section className="rounded-2xl border border-origin-border bg-origin-surface/70 p-4" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusBadge status={job.status} cancelRequested={job.cancelRequested} />
          {ACTIVE.has(job.status) && <button type="button" onClick={() => void cancelJob()} disabled={job.cancelRequested || busy} className="min-h-11 rounded-xl border border-origin-danger/50 bg-origin-danger/10 px-4 text-sm font-bold text-origin-danger disabled:cursor-not-allowed disabled:opacity-50">{job.cancelRequested ? (ja ? '取り消しを確認中…' : 'Confirming cancellation…') : (ja ? '依頼を取り消す' : 'Cancel request')}</button>}
        </div>
        <p className="mt-2 text-sm leading-6 text-origin-muted">{job.cancelRequested && ACTIVE.has(job.status) ? '取り消しています。止まったか確認しています。' : STATUS_DETAILS[job.status]}</p>
        <details className="mt-2 border-t border-origin-border pt-2 text-[13px]">
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">{ja ? '依頼の情報' : 'Request info'}</summary>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2"><dt className="text-origin-muted">{ja ? '依頼番号' : 'Request ID'}</dt><dd className="truncate font-mono" title={job.jobId}>{job.jobId}</dd><dt className="text-origin-muted">{ja ? '更新時刻' : 'Updated'}</dt><dd>{formatTime(job.updatedAt)}</dd></dl>
        </details>
      </section>}

      <OriginAgentActionProgressV31 status={job?.status ?? null} />

      <OriginCodingWorkspaceV31 result={result} state={resultState} changedPaths={job?.changedPaths ?? []} language={language} />
    </div>
  </section>;
}

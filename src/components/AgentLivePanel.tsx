import { useState } from 'react';
import OriginCatState, { type OriginCatStateKind } from './OriginCatState';
import { safeExternalUrl } from '../research/researchReport';
import type { AgentRunStepStateView, AgentRunView } from '../agent/agentRunClient';
import { stripOrphanCitationMarkerLines } from '../agent/agentCitationMarkers';

/**
 * エージェント実況ビュー（ライブビュー）PR-L2。
 * 設計正本: AGENT_LIVE_VIEW_DESIGN_2026-11-13 §4・§5.1。
 *
 * エージェントの実処理はブラウザではなく検索とページ取得なので、
 * このパネルは「実際に取得したページのタイトル・URL・抜粋」を
 * ミニブラウザ風に映す。スクリーンショットや実ブラウザの埋め込みは
 * しない（§7）。表示は平易な項目タイトルと見たページの中身までで、
 * 生ログ・HTML・内部用語・エラーコードは出さない（作業工程表示
 * ルール 2026-11-09、エージェント画面の例外はノリさんの明示希望
 * 2026-11-13 による）。
 *
 * データは run 記録の stepsState（PR-L1 の liveDetail）。liveDetail
 * の無い旧記録・旧ステップは経過行だけで表示し、壊れない。
 */

type LiveStep = { toolName: string; params: Record<string, unknown> };

export type AgentLiveStatusHint = 'active' | 'completed' | 'failed' | 'held';

// 表示文言はUI言語に従う（外部監査 2026-12-11：英語表示でも
// このパネルだけ日本語固定だった）。
const TOOL_LABELS_JA: Record<string, string> = {
  document_generator: '文書を作る',
  code_interpreter: 'コードを作って確認する',
  image_prompt_compiler: '画像を作るための指示文を作る',
  web_search_grounding: 'ウェブで調べる',
  repository_explorer: 'ファイルの一覧を見る',
  file_reader: 'ファイルを読む',
  file_writer: 'ファイルを作る・直す',
  verification_runner: 'テストと動作確認',
};

const TOOL_LABELS_EN: Record<string, string> = {
  document_generator: 'Create a document',
  code_interpreter: 'Write and check code',
  image_prompt_compiler: 'Write an image prompt',
  web_search_grounding: 'Search the web',
  repository_explorer: 'List files',
  file_reader: 'Read a file',
  file_writer: 'Create or edit a file',
  verification_runner: 'Test and verify',
};

function liveToolLabel(toolName: string, ja: boolean): string {
  return (ja ? TOOL_LABELS_JA : TOOL_LABELS_EN)[toolName] ?? (ja ? '作業' : 'Task');
}

/** 実行中ステップの平易な状態文（実態に即した表現に限る）。 */
function liveActivityLabel(toolName: string, ja: boolean): string {
  const activitiesJa: Record<string, string> = {
    document_generator: '文書を作っています',
    code_interpreter: 'コードを作って確認しています',
    image_prompt_compiler: '画像を作るための指示文を作っています',
    web_search_grounding: 'ウェブで調べています',
    repository_explorer: 'ファイルの一覧を見ています',
    file_reader: 'ファイルを読んでいます',
    file_writer: 'ファイルを作っています',
    verification_runner: 'テストと動作確認をしています',
  };
  const activitiesEn: Record<string, string> = {
    document_generator: 'Creating a document',
    code_interpreter: 'Writing and checking code',
    image_prompt_compiler: 'Writing an image prompt',
    web_search_grounding: 'Searching the web',
    repository_explorer: 'Listing files',
    file_reader: 'Reading a file',
    file_writer: 'Creating a file',
    verification_runner: 'Testing and verifying',
  };
  return (ja ? activitiesJa : activitiesEn)[toolName] ?? (ja ? '作業を進めています' : 'Working on it');
}

function stepStatusLabel(status: string, ja: boolean): string {
  if (status === 'completed') return ja ? '完了' : 'Done';
  if (status === 'running') return ja ? '実行中' : 'Running';
  if (status === 'failed' || status === 'blocked') return ja ? '止まりました' : 'Stopped';
  return ja ? 'まだ' : 'Pending';
}

/** ステップの所要時間の平易な表記（タスクボードの詳細でも使う）。 */
export function formatStepDuration(detail: AgentRunStepStateView['liveDetail'], ja = true): string | null {
  if (!detail || typeof detail.startedAt !== 'number' || typeof detail.finishedAt !== 'number') return null;
  if (detail.finishedAt < detail.startedAt) return null;
  const seconds = Math.round((detail.finishedAt - detail.startedAt) / 1000);
  if (seconds < 1) return ja ? '1秒未満' : 'under 1s';
  if (seconds < 60) return ja ? `${seconds}秒` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (!ja) return rest > 0 ? `${minutes}m ${rest}s` : `${minutes}m`;
  return rest > 0 ? `${minutes}分${rest}秒` : `${minutes}分`;
}

/**
 * 出典オリジンのファビコン（設計 §4.2）。クライアント側だけで完結
 * させ、第三者のファビコンサービスは使わない。読めなければ
 * ドメイン先頭文字のチップにフォールバックする。
 */
function SourceFavicon({ url, domain }: { url: string; domain?: string }) {
  const [failed, setFailed] = useState(false);
  const safe = safeExternalUrl(url);
  let origin: string | null = null;
  let host = domain ?? '';
  if (safe) {
    const parsed = new URL(safe);
    origin = parsed.origin;
    if (!host) host = parsed.hostname;
  }
  const letter = (host || '?').charAt(0).toUpperCase();
  if (!origin || failed) {
    return <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-origin-surface-muted text-[13px] font-bold text-origin-muted">{letter}</span>;
  }
  return <img src={`${origin}/favicon.ico`} alt="" width={20} height={20} loading="lazy" onError={() => setFailed(true)} className="h-5 w-5 shrink-0 rounded" />;
}

type LiveRow = {
  step: LiveStep;
  index: number;
  state?: AgentRunStepStateView;
};

export default function AgentLivePanel({ steps, runView, statusHint, catState, language = 'ja' }: {
  steps: LiveStep[];
  runView: AgentRunView | null;
  statusHint: AgentLiveStatusHint;
  catState: OriginCatStateKind;
  language?: 'ja' | 'en';
}) {
  const ja = language !== 'en';
  const [selectedSource, setSelectedSource] = useState<{ stepId: string; index: number } | null>(null);

  const rows: LiveRow[] = steps.map((step, index) => ({
    step,
    index,
    state: runView?.stepsState.find((item) => item.id === `task-${index + 1}`) ?? runView?.stepsState[index],
  }));

  const runningRow = rows.find((row) => row.state?.status === 'running');
  const allCompleted = rows.length > 0 && rows.every((row) => row.state?.status === 'completed');

  let headline: string;
  if (allCompleted || runView?.status === 'completed' || statusHint === 'completed') {
    headline = ja ? '作業が完了しました' : 'Work completed';
  } else if (runView?.status === 'failed' || runView?.status === 'cancelled' || runView?.status === 'expired' || statusHint === 'failed') {
    headline = ja ? '作業が止まりました' : 'Work stopped';
  } else if (runView?.status === 'held' || statusHint === 'held') {
    headline = ja ? '実行は保留中です' : 'Run is on hold';
  } else if (runningRow) {
    headline = liveActivityLabel(runningRow.step.toolName, ja);
  } else {
    headline = ja ? '作業を進めています' : 'Working on it';
  }

  // 枠（アドレスバー＋本文）に映す対象: 出典を持つ調査ステップを
  // 優先し（実行中→最新の完了分）、無ければ実行中／直近のファイル
  // ステップの対象パスを出す。出典がまだ無い実行中の調査ステップ
  // は、検索語だけの枠を出す（Q17-03）。それ以外は枠自体を出さない。
  const researchRows = rows.filter((row) => row.step.toolName === 'web_search_grounding'
    && (row.state?.liveDetail?.sources?.length ?? 0) > 0);
  const focusResearch = researchRows.find((row) => row.state?.status === 'running')
    ?? researchRows[researchRows.length - 1];
  const currentRow = runningRow ?? [...rows].reverse().find((row) => row.state && row.state.status !== 'queued');
  const focusFile = !focusResearch && currentRow
    && (currentRow.step.toolName === 'file_reader' || currentRow.step.toolName === 'file_writer')
    && typeof currentRow.step.params.path === 'string' && currentRow.step.params.path.length > 0
    ? currentRow
    : undefined;

  // 実行中の調査ステップ（Q17-03）: 出典はまだ届いていないが、
  // ステップ開始の書き込み（開始時刻＋検索語）があれば「何を
  // 調べているか」を枠に出す。ページ名や URL は、取得できるまで
  // 作らない（完了時に出典の枠へ差し替わる）。
  const runningResearch = !focusResearch && runningRow?.step.toolName === 'web_search_grounding'
    ? runningRow
    : undefined;
  const runningQuery = runningResearch?.state?.liveDetail?.query;

  const focusSources = focusResearch?.state?.liveDetail?.sources ?? [];
  const focusStepId = focusResearch?.state?.id ?? '';
  const selectedIndex = focusResearch
    ? (selectedSource && selectedSource.stepId === focusStepId
      ? Math.min(selectedSource.index, focusSources.length - 1)
      : 0)
    : 0;
  const focusSource = focusResearch ? focusSources[selectedIndex] : undefined;
  const focusHref = focusSource ? safeExternalUrl(focusSource.url) : null;
  const focusQuery = focusResearch?.state?.liveDetail?.query;
  const otherSources = focusSources
    .map((source, index) => ({ source, index }))
    .filter(({ index }) => index !== selectedIndex);

  return <section aria-label={ja ? 'いまの作業' : 'Current work'} className="p-4">
    <div className="flex items-center gap-2">
      <OriginCatState state={catState} size={40} />
      <h3 className="text-sm font-bold">{ja ? 'いまの作業' : 'Current work'}</h3>
      <span className="text-sm font-semibold">{headline}</span>
    </div>

    {focusResearch && focusSource && <div className="mt-3">
      <div className="overflow-hidden rounded-xl border border-origin-border">
        <div className="border-b border-origin-border bg-origin-surface-muted px-3 py-2">
          <div className="flex items-start gap-2">
            <span className="mt-0.5"><SourceFavicon url={focusSource.url} domain={focusSource.domain} /></span>
            <div className="min-w-0">
              <p className="break-words text-sm font-bold leading-5">{focusSource.title}</p>
              <p className="break-all text-[13px] leading-5 text-origin-muted">{focusSource.url}</p>
            </div>
          </div>
          {focusHref
            ? <a href={focusHref} target="_blank" rel="noreferrer" className="origin-touch-link mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--accent-primary)] underline">{ja ? '原文を開く' : 'Open source'}</a>
            : <p className="mt-1 text-[13px] font-semibold leading-5 text-origin-warning">{ja ? '安全なHTTPS URLとして確認できないためリンクを無効化しました。' : 'Link disabled: not a verified HTTPS URL.'}</p>}
        </div>
        {focusQuery && <p className="px-3 pt-2 text-[13px] text-origin-muted">{ja ? `「${focusQuery}」で${focusResearch.state?.status === 'running' ? '調べています' : '調べました'}` : `${focusResearch.state?.status === 'running' ? 'Searching' : 'Searched'} for “${focusQuery}”`}</p>}
        {focusSource.excerpt && <p className="whitespace-pre-wrap break-words px-3 py-2 text-sm leading-6">{focusSource.excerpt}</p>}
      </div>

      {otherSources.length > 0 && <div className="mt-2">
        <p className="text-[13px] font-bold text-origin-muted">{ja ? 'ほかに見たページ' : 'Other pages viewed'}</p>
        <ul className="mt-1 space-y-1">
          {otherSources.map(({ source, index }) => <li key={`${source.url}-${index}`}>
            <button type="button" onClick={() => setSelectedSource({ stepId: focusStepId, index })}
              className="origin-secondary-button flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
              <SourceFavicon url={source.url} domain={source.domain} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{source.title}</span>
              {source.domain && <span className="shrink-0 text-[13px] text-origin-muted">{source.domain}</span>}
            </button>
          </li>)}
        </ul>
      </div>}
    </div>}

    {runningResearch && runningQuery && <div className="mt-3 overflow-hidden rounded-xl border border-origin-border">
      <div className="border-b border-origin-border bg-origin-surface-muted px-3 py-2">
        <p className="text-[13px] text-origin-muted">{ja ? `「${runningQuery}」で調べています` : `Searching for “${runningQuery}”`}</p>
      </div>
      <p className="px-3 py-2 text-sm leading-6">{ja ? 'ページを探しています。見つけたページはここに表示されます。' : 'Looking for pages. Pages found will appear here.'}</p>
    </div>}

    {focusFile && <div className="mt-3 rounded-xl border border-origin-border bg-origin-surface-muted px-3 py-2">
      <p className="text-[13px] font-bold text-origin-muted">{ja ? '対象のファイル' : 'Target file'}</p>
      <p className="break-all text-sm font-semibold">{String(focusFile.step.params.path)}</p>
    </div>}

    <p className="mt-4 text-[13px] font-bold text-origin-muted">{ja ? '経過' : 'Progress'}</p>
    <ol className="mt-1 space-y-1.5">
      {rows.map((row) => {
        const status = row.state?.status ?? 'queued';
        const duration = formatStepDuration(row.state?.liveDetail, ja);
        const sourceCount = row.state?.liveDetail?.sources?.length ?? 0;
        const meta = [
          ...(sourceCount > 0 ? [ja ? `出典${sourceCount}件` : `${sourceCount} sources`] : []),
          ...(duration ? [duration] : []),
        ].join(' · ');
        return <li key={row.state?.id ?? `step-${row.index}`} className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="text-origin-muted">{row.index + 1}.</span>
          <span className="font-semibold">{liveToolLabel(row.step.toolName, ja)}</span>
          <span className="inline-flex items-center gap-1 text-[13px] font-bold">
            {status === 'running' && <span aria-hidden="true" className="inline-block h-2 w-2 animate-pulse rounded-full bg-current" />}
            {stepStatusLabel(status, ja)}
          </span>
          {meta && <span className="text-[13px] text-origin-muted">{meta}</span>}
        </li>;
      })}
    </ol>
  </section>;
}

/**
 * 調査ステップの成果物（出典 JSON）の判定。最終ステップが調査の
 * run では、成果物は `{ provider, sources: [...] }` の JSON 文字列
 * で届く。それを生のまま見せず、出典カードで表示するための入口。
 * 形が合わなければ null を返し、呼び出し側は従来の Markdown 表示
 * にフォールバックする。
 */
export type AgentResearchArtifactSource = {
  title: string;
  url: string;
  domain?: string;
  excerpt?: string;
  evidenceLevel?: string;
};

export function parseAgentResearchArtifact(text: string): { sources: AgentResearchArtifactSource[]; resultKind?: string; title?: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.provider !== 'string' || !Array.isArray(record.sources)) return null;
  const sources: AgentResearchArtifactSource[] = [];
  for (const raw of record.sources) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.title !== 'string' || typeof item.url !== 'string') continue;
    const source: AgentResearchArtifactSource = { title: item.title, url: item.url };
    if (typeof item.domain === 'string' && item.domain) source.domain = item.domain;
    if (typeof item.excerpt === 'string' && item.excerpt) source.excerpt = item.excerpt;
    if (typeof item.evidenceLevel === 'string' && item.evidenceLevel) source.evidenceLevel = item.evidenceLevel;
    sources.push(source);
  }
  return {
    sources,
    ...(typeof record.resultKind === 'string' ? { resultKind: record.resultKind } : {}),
    ...(typeof record.title === 'string' && record.title ? { title: record.title } : {}),
  };
}

/**
 * The answer envelope a research-final run now delivers (answer
 * composition, 2026-12-09): the composed answer body plus the
 * screened sources as its evidence. Returns null for anything else,
 * so callers fall back to the research / markdown renderings.
 */
export type AgentAnswerArtifact = {
  title: string;
  body: string;
  sources: AgentResearchArtifactSource[];
};

export function parseAgentAnswerArtifact(text: string): AgentAnswerArtifact | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.kind !== 'agent-answer' || typeof record.body !== 'string' || !record.body.trim()) return null;
  const sources: AgentResearchArtifactSource[] = [];
  if (Array.isArray(record.sources)) {
    for (const raw of record.sources) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.title !== 'string' || typeof item.url !== 'string') continue;
      const source: AgentResearchArtifactSource = { title: item.title, url: item.url };
      if (typeof item.domain === 'string' && item.domain) source.domain = item.domain;
      if (typeof item.excerpt === 'string' && item.excerpt) source.excerpt = item.excerpt;
      if (typeof item.evidenceLevel === 'string' && item.evidenceLevel) source.evidenceLevel = item.evidenceLevel;
      sources.push(source);
    }
  }
  return {
    title: typeof record.title === 'string' && record.title ? record.title : '作業の結果',
    // Saved bodies from before the gate fix can end in a lone
    // citation marker; sweep it at display time.
    body: stripOrphanCitationMarkerLines(record.body),
    sources,
  };
}

/**
 * 調査成果物の出典カード表示（ResearchSourcesSection と同じ型）。
 * 抜粋は成果物そのものの中身なので、カード内にそのまま載せる。
 * URL は safeExternalUrl で検証できた場合だけリンクにする。
 */
export function AgentResearchSourceCards({ sources, language = 'ja' }: { sources: AgentResearchArtifactSource[]; language?: 'ja' | 'en' }) {
  const ja = language !== 'en';
  return <section aria-label={ja ? '出典' : 'Sources'}>
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="m-0 text-sm font-bold">{ja ? '出典' : 'Sources'}</h3>
      <span className="rounded-full border border-origin-border px-3 py-1 text-[13px]">{ja ? `${sources.length}件` : sources.length}</span>
    </div>
    {sources.length === 0
      ? <p className="mt-3 text-sm text-origin-muted">{ja ? '取得できた出典はありませんでした。' : 'No sources could be retrieved.'}</p>
      : <div className="mt-3 space-y-3">{sources.map((source, index) => {
        const href = safeExternalUrl(source.url);
        return <article key={`${source.url}-${index}`} className="origin-agent-result-text min-w-0 rounded-xl border border-origin-border p-3">
          <h4 className="text-sm font-bold">{source.title}</h4>
          <p className="mt-1 text-[13px] text-origin-muted">
            {[source.domain, source.evidenceLevel ? (source.evidenceLevel === 'extracted' ? (ja ? '本文確認済み' : 'Full text verified') : (ja ? '検索結果の要約' : 'Search summary')) : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {source.excerpt && <p className="mt-2 whitespace-pre-wrap text-sm leading-6">{source.excerpt}</p>}
          {href
            ? <a href={href} target="_blank" rel="noreferrer" className="origin-touch-link mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-[var(--accent-primary)] underline">{ja ? '原文を開く' : 'Open source'}</a>
            : <p className="mt-2 text-[13px] font-semibold text-origin-warning">{ja ? '安全なHTTPS URLとして確認できないためリンクを無効化しました。' : 'Link disabled: not a verified HTTPS URL.'}</p>}
        </article>;
      })}</div>}
  </section>;
}

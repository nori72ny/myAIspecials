import React, { useEffect, useRef, useState } from 'react';

export type OriginCodingResultStateV31 = 'pending' | 'available' | 'unavailable' | 'not_applicable';
export type OriginCodingVerificationKindV31 = 'typecheck' | 'lint' | 'test' | 'build';

export type OriginCodingResultV31 = {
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
    kind: OriginCodingVerificationKindV31;
    ok: boolean;
    exitCode: number | null;
    timedOut: boolean;
    attempt: number;
  }>;
};

type WorkspaceTab = 'files' | 'diff' | 'tests';

type Props = {
  result: OriginCodingResultV31 | null;
  state: OriginCodingResultStateV31;
  changedPaths: string[];
  language?: 'ja' | 'en';
};

const CHECKS: readonly OriginCodingVerificationKindV31[] = ['typecheck', 'lint', 'test', 'build'];
// 表示文言はUI言語に従う（外部監査 2026-12-11：英語表示でも
// この結果表示だけ日本語固定だった）。
const CHECK_KIND_LABELS: Record<'ja' | 'en', Record<OriginCodingVerificationKindV31, string>> = {
  ja: { typecheck: '型チェック', lint: '書き方のチェック', test: 'テスト', build: 'ビルド' },
  en: { typecheck: 'Type check', lint: 'Lint', test: 'Tests', build: 'Build' },
};
const DIFF_KIND_LABELS: Record<'ja' | 'en', Record<string, string>> = {
  ja: { modified: '変更', created: '新規', changed: '変更あり' },
  en: { modified: 'Modified', created: 'New', changed: 'Changed' },
};
const TABS: ReadonlyArray<{ id: WorkspaceTab; labelJa: string; labelEn: string }> = [
  { id: 'files', labelJa: 'ファイル', labelEn: 'Files' },
  { id: 'diff', labelJa: '変更内容', labelEn: 'Changes' },
  { id: 'tests', labelJa: '確認結果', labelEn: 'Verification' },
];

function EmptyEvidence({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-origin-border p-6 text-center text-sm leading-6 text-origin-muted">{children}</div>;
}

function UnavailableNotice({ children }: { children: React.ReactNode }) {
  return <div role="status" className="rounded-xl border border-origin-warning/50 bg-origin-warning/10 p-4 text-sm leading-6 text-origin-warning">{children}</div>;
}

function verificationState(result: OriginCodingResultV31 | null, state: OriginCodingResultStateV31, kind: OriginCodingVerificationKindV31, ja: boolean) {
  const check = result?.verificationChecks.find(item => item.kind === kind);
  const label = check
    ? check.ok ? (ja ? '問題なし' : 'Passed') : (ja ? '問題あり' : 'Failed')
    : result ? (ja ? '未実施' : 'Not run')
    : state === 'unavailable' ? (ja ? '対象外' : 'N/A')
    : state === 'not_applicable' ? (ja ? '取り消し済み' : 'Cancelled')
    : (ja ? '確認中' : 'Checking');
  const detail = check
    ? (ja ? `終了コード ${check.exitCode ?? 'null'}${check.timedOut ? ' · 時間切れ' : ''}` : `Exit code ${check.exitCode ?? 'null'}${check.timedOut ? ' · timed out' : ''}`)
    : result ? (ja ? '終わる前に止まったため、実施していません' : 'Not run because it stopped before finishing')
    : state === 'unavailable' ? (ja ? '結果を取得できませんでした' : 'The result could not be retrieved')
    : state === 'not_applicable' ? (ja ? '取り消されたため、実施していません' : 'Not run because the request was cancelled')
    : (ja ? 'まだ実施していません' : 'Not run yet');
  return { check, label, detail };
}

function FilesPanel({ result, state, changedPaths, language = 'ja' }: Props) {
  const ja = language !== 'en';
  const kindByPath = new Map(result?.diffs.map(diff => [diff.path, diff.kind]) ?? []);
  return <div className="space-y-3" aria-labelledby="coding-files-title">
    <h3 id="coding-files-title" className="sr-only">{ja ? 'ファイル' : 'Files'}</h3>
    {state === 'unavailable' && <UnavailableNotice>{ja ? '詳しい変更内容を取得できませんでした。変更したファイル名だけを表示します。' : 'Detailed changes could not be retrieved. Showing changed file names only.'}</UnavailableNotice>}
    {changedPaths.length === 0
      ? <EmptyEvidence>{ja ? '変更したファイルはまだ決まっていません。' : 'Changed files are not decided yet.'}</EmptyEvidence>
      : <ul className="space-y-2" aria-label={ja ? '変更したファイル' : 'Changed files'}>{changedPaths.map(path => <li key={path} className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-origin-border bg-origin-surface/70 px-3 py-2">
          <code className="min-w-0 break-all text-[13px] font-semibold">{path}</code>
          <span className="shrink-0 rounded-full bg-origin-surface-muted px-2 py-1 text-[13px] font-bold uppercase text-origin-muted">{DIFF_KIND_LABELS[ja ? 'ja' : 'en'][kindByPath.get(path) ?? 'changed'] ?? (ja ? '変更あり' : 'Changed')}</span>
        </li>)}</ul>}
  </div>;
}

function DiffPanel({ result, state, changedPaths, language = 'ja' }: Props) {
  const ja = language !== 'en';
  return <div className="space-y-4" aria-labelledby="coding-diff-title">
    <h3 id="coding-diff-title" className="sr-only">{ja ? '変更内容' : 'Changes'}</h3>
    {state === 'unavailable' && <UnavailableNotice>{ja ? '詳しい変更内容を取得できませんでした。依頼の状態とファイル名は残っています。' : 'Detailed changes could not be retrieved. The request status and file names remain.'}</UnavailableNotice>}
    {changedPaths.length === 0 && !result?.diffs.length ? <EmptyEvidence>{ja ? '変更内容はまだ決まっていません。' : 'Changes are not decided yet.'}</EmptyEvidence> : null}
    {result?.diffs.map((diff, index) => <article key={`${diff.path}-${index}`} className="overflow-hidden rounded-xl border border-origin-border">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-origin-border bg-origin-surface-muted px-3 py-2">
        <code className="break-all text-[13px] font-semibold">{diff.path}</code>
        <span className="rounded-full bg-origin-surface-muted px-2 py-1 text-[13px] font-bold text-origin-ink">{DIFF_KIND_LABELS[ja ? 'ja' : 'en'][diff.kind] ?? diff.kind}</span>
      </header>
      {!diff.previewAvailable
        ? <p className="p-4 text-[13px] leading-5 text-origin-muted">{ja ? '変更内容のプレビューは表示できません。ファイル名だけを表示します。' : 'A preview of the changes is not available. Showing the file name only.'}</p>
        : <div className="grid md:grid-cols-2">
            <div className="min-w-0 border-b border-origin-border md:border-b-0 md:border-r">
              <div className="border-b border-origin-border px-3 py-2 text-[13px] font-bold uppercase tracking-wider text-origin-danger">{ja ? '変更前' : 'Before'}</div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[13px] leading-5">{diff.before ?? (ja ? '（新規ファイル）' : '(new file)')}</pre>
              {diff.beforeTruncated && <p className="px-3 pb-3 text-[13px] font-bold text-origin-warning">{ja ? '一部だけ表示しています' : 'Showing part of the file'}</p>}
            </div>
            <div className="min-w-0">
              <div className="border-b border-origin-border px-3 py-2 text-[13px] font-bold uppercase tracking-wider text-origin-success">{ja ? '変更後' : 'After'}</div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[13px] leading-5">{diff.after ?? (ja ? '（取得できませんでした）' : '(could not be retrieved)')}</pre>
              {diff.afterTruncated && <p className="px-3 pb-3 text-[13px] font-bold text-origin-warning">{ja ? '一部だけ表示しています' : 'Showing part of the file'}</p>}
            </div>
          </div>}
    </article>)}
    {!result?.diffs.length && changedPaths.map(path => <div key={path} className="rounded-xl border border-origin-border px-3 py-2 font-mono text-[13px]">{path}</div>)}
  </div>;
}

function TestsPanel({ result, state, language = 'ja' }: Pick<Props, 'result' | 'state' | 'language'>) {
  const ja = language !== 'en';
  return <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-labelledby="coding-verification-title">
    <h3 id="coding-verification-title" className="sr-only">{ja ? '確認結果' : 'Verification'}</h3>
    {CHECKS.map(kind => {
      const { check, label, detail } = verificationState(result, state, kind, ja);
      return <div key={kind} className="rounded-xl border border-origin-border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-bold tracking-wide text-origin-muted">{CHECK_KIND_LABELS[ja ? 'ja' : 'en'][kind]}</span>
          <span className={`text-sm font-black ${check?.ok ? 'text-origin-success' : check ? 'text-origin-danger' : 'text-origin-placeholder'}`}>{label}</span>
        </div>
        <p className="mt-2 text-[13px] text-origin-muted">{detail}</p>
      </div>;
    })}
  </div>;
}

function VerificationSnapshot({ result, state, language = 'ja' }: Pick<Props, 'result' | 'state' | 'language'>) {
  const ja = language !== 'en';
  return <div className="mt-3 flex flex-wrap gap-2" aria-label="Verification snapshot">{CHECKS.map(kind => {
    const { check, label } = verificationState(result, state, kind, ja);
    return <span key={kind} className="inline-flex items-center gap-2 rounded-full border border-origin-border px-2 py-1 text-[13px] font-bold">
      <span className="text-origin-muted">{CHECK_KIND_LABELS[ja ? 'ja' : 'en'][kind]}</span>
      <span className={check?.ok ? 'text-origin-success' : check ? 'text-origin-danger' : 'text-origin-muted'}>{label}</span>
    </span>;
  })}</div>;
}

export default function OriginCodingWorkspaceV31(props: Props) {
  const ja = props.language !== 'en';
  const hasEvidence = props.result !== null || props.changedPaths.length > 0 || props.state !== 'pending';
  const [selectedTab, setSelectedTab] = useState<WorkspaceTab>('files');
  const manualSelectionRef = useRef(false);
  const changedCount = props.changedPaths.length;
  const checkCount = props.result?.verificationChecks.length ?? 0;
  const diffCount = props.result?.diffs.length ?? 0;

  useEffect(() => {
    if (props.state === 'pending' && props.result === null && props.changedPaths.length === 0) {
      manualSelectionRef.current = false;
      setSelectedTab('files');
      return;
    }
    if (!manualSelectionRef.current && diffCount > 0) setSelectedTab('diff');
  }, [diffCount, props.changedPaths.length, props.result, props.state]);

  const selectTab = (tab: WorkspaceTab) => {
    manualSelectionRef.current = true;
    setSelectedTab(tab);
  };

  if (!hasEvidence) return null;

  return <section className="rounded-2xl border border-origin-border bg-origin-surface/70 p-4" aria-labelledby="coding-workspace-v31-title">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-[13px] font-bold uppercase tracking-[0.18em] text-origin-muted">{ja ? '結果' : 'Result'}</p>
        <h2 id="coding-workspace-v31-title" className="mt-1 text-lg font-black">{ja ? '変更内容と確認結果' : 'Changes and verification'}</h2>
      </div>
      <div className="flex flex-wrap gap-2 text-[13px] font-bold text-origin-muted">
        <span className="rounded-full border border-origin-border px-2 py-1">{ja ? `${changedCount}件のファイル` : `${changedCount} files`}</span>
        <span className="rounded-full border border-origin-border px-2 py-1">{ja ? `${checkCount}件の確認` : `${checkCount} checks`}</span>
        {props.result && <span className="rounded-full border border-origin-border px-2 py-1">{ja ? `修正 ${props.result.repairRounds}回` : `${props.result.repairRounds} repair rounds`}</span>}
      </div>
    </div>

    <VerificationSnapshot result={props.result} state={props.state} language={props.language} />

    <div className="mt-4 overflow-x-auto pb-1">
      <div role="tablist" aria-label="Coding workspace views" className="flex min-w-max gap-2">
        {TABS.map(tab => <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={selectedTab === tab.id}
          aria-controls={`coding-workspace-panel-${tab.id}`}
          id={`coding-workspace-tab-${tab.id}`}
          onClick={() => selectTab(tab.id)}
          className={`min-h-11 rounded-xl border px-3 text-sm font-bold ${selectedTab === tab.id ? 'border-origin-brand-border bg-origin-brand-soft text-origin-brand' : 'border-origin-border bg-origin-surface/70 text-origin-muted'}`}
        >
          {ja ? tab.labelJa : tab.labelEn}
        </button>)}
      </div>
    </div>

    <div className="mt-4" role="tabpanel" id={`coding-workspace-panel-${selectedTab}`} aria-labelledby={`coding-workspace-tab-${selectedTab}`}>
      {selectedTab === 'files' && <FilesPanel {...props} />}
      {selectedTab === 'diff' && <DiffPanel {...props} />}
      {selectedTab === 'tests' && <TestsPanel result={props.result} state={props.state} language={props.language} />}
    </div>
  </section>;
}
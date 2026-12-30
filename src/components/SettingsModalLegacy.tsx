import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronRight, Copy, Download, Globe, Info, Laptop, Moon, RotateCcw, ShieldCheck, Sun, Upload, X } from 'lucide-react';
import { getTranslations } from '../i18n';
import type { Settings } from '../types';
import { cn } from '../utils';
import LocationSettings from './LocationSettings';
import McpConnectionsSettings from './McpConnectionsSettings';
import PersonalizationSettings from './PersonalizationSettings';
import MarosukeCustomizeSettings from './marosuke/MarosukeCustomizeSettings';
import VoiceOutputSettings from './VoiceOutputSettings';
import OwnerLoginSettings from './OwnerLoginSettings';
import { setSessionCredential, useSessionCredential } from '../security/sessionCredentials';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  settings: Settings;
  updateSettings: (settings: Settings) => void;
  savedConversationCount?: number;
  onExportHistory?: () => void;
  onImportHistory?: (file: File) => Promise<void>;
  onResetHistory?: () => void;
  /** Ids of saved conversation sessions that still exist (memory source links). */
  sourceSessionIds?: ReadonlySet<string>;
  /** Opens the conversation a memory item came from, when it still exists. */
  onOpenSourceSession?: (sessionId: string) => void;
  /** Section to bring into view when the modal opens (e.g. from the code screen's key guidance, or the admin-key guidance on the agent board / remaining-requests page). */
  focusSection?: 'coding' | 'admin' | null;
}

const FULL_RELEASE_SHA = /^[0-9a-f]{40}$/i;
type ReleaseIdentity = { status: 'loading' } | { status: 'ready'; sha: string } | { status: 'unavailable' };
type SettingsTab = 'appearance' | 'conversation' | 'connection';
type HistoryStatus = { kind: 'idle' } | { kind: 'success'; message: string } | { kind: 'error'; message: string };

export default function SettingsModalLegacy({
  isOpen, onClose, settings, updateSettings,
  savedConversationCount = 0,
  onExportHistory = () => undefined,
  onImportHistory = async () => undefined,
  onResetHistory = () => undefined,
  sourceSessionIds,
  onOpenSourceSession,
  focusSection,
}: Props) {
  const t = getTranslations(settings.language);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const scrollRegionRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const importInputRef = useRef<HTMLInputElement>(null);
  // UI/UX P1-3（2026-12-24）：設定を「見た目／会話／連携・安全」の
  // 3分類タブに整理する。項目・挙動・保存は変えず、表示の分類のみ。
  // 非表示のパネルもマウントしたまま hidden にするため、入力中の
  // 状態（個人化の編集・開いた details 等）はタブ切替で失われない。
  // キー案内から開かれたときは、その節のある「連携・安全」を初期
  // タブにする。
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    focusSection === 'coding' || focusSection === 'admin' ? 'connection' : 'appearance',
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [mcpConfigured, setMcpConfigured] = useState(false);
  const [releaseIdentity, setReleaseIdentity] = useState<ReleaseIdentity>({ status: 'loading' });
  const [showFullReleaseSha, setShowFullReleaseSha] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>({ kind: 'idle' });
  const codingKey = useSessionCredential('coding');
  const adminKey = useSessionCredential('admin');
  const selectedTheme = settings.selectedTheme === 'light' || settings.selectedTheme === 'dark' || settings.selectedTheme === 'system' ? settings.selectedTheme : 'system';
  const selectedDesignTheme = settings.designTheme === 'luxury' || settings.designTheme === 'glass' ? settings.designTheme : 'minimal';

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => closeButtonRef.current?.focus(), 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); return; }
      if (event.key !== 'Tab') return;
      const dialog = closeButtonRef.current?.closest('[role="dialog"]');
      const focusable = Array.from(dialog?.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') ?? []).filter((element) => {
        // Controls inside a closed <details> are not rendered and cannot
        // take focus; its <summary> stays focusable so the disclosure can
        // still be opened from the keyboard.
        // Controls in a non-selected settings tab panel are hidden
        // and cannot take focus (UI/UX P1-3).
        if (element.closest('[hidden]')) return false;
        const details = element.closest('details');
        if (details && !details.open && element.tagName !== 'SUMMARY') return false;
        // Elements the author deliberately removed from the tab order
        // (tabIndex -1, e.g. the hidden file input) are not trap
        // candidates either, so the wrap order stays the tab order.
        return element.tabIndex >= 0;
      });
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => { window.clearTimeout(focusTimer); window.removeEventListener('keydown', handleKeyDown); previouslyFocused?.focus(); };
  }, [isOpen]);

  // 特定の節への案内から開かれたときは、その節の入力欄まで移動して
  // フォーカスする（コード画面の実行キー案内と、管理者キー案内）。
  // 管理者キーの節は閉じた <details> の中にあるため、先に開いてから
  // 移動する。通常の開き方では focusSection が無いため、従来どおり
  // 閉じるボタンへのフォーカスが担う。
  useEffect(() => {
    if (isOpen && (focusSection === 'coding' || focusSection === 'admin')) setActiveTab('connection');
  }, [isOpen, focusSection]);

  useEffect(() => {
    if (!isOpen || (focusSection !== 'coding' && focusSection !== 'admin')) return;
    const timer = window.setTimeout(() => {
      const inputId = focusSection === 'admin' ? 'settings-admin-key' : 'settings-coding-key';
      const input = document.getElementById(inputId);
      if (!input) return;
      const details = input.closest('details');
      if (details && !details.open) details.open = true;
      if (typeof input.scrollIntoView === 'function') input.scrollIntoView({ block: 'center' });
      input.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [isOpen, focusSection]);

  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    let active = true;
    const timeoutId = window.setTimeout(() => { if (active) { controller.abort(); setReleaseIdentity({ status: 'unavailable' }); } }, 5_000);
    setReleaseIdentity({ status: 'loading' });
    setShowFullReleaseSha(false);
    setCopyStatus('idle');
    setHistoryStatus({ kind: 'idle' });
    void (async () => {
      try {
        const response = await fetch('/api/health', { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('release identity request failed');
        const payload: unknown = await response.json();
        const releaseSha = payload && typeof payload === 'object' && 'releaseSha' in payload ? (payload as { releaseSha?: unknown }).releaseSha : undefined;
        if (typeof releaseSha !== 'string' || !FULL_RELEASE_SHA.test(releaseSha)) throw new Error('release identity is invalid');
        if (active) { window.clearTimeout(timeoutId); setReleaseIdentity({ status: 'ready', sha: releaseSha.toLowerCase() }); }
      } catch {
        if (active) { window.clearTimeout(timeoutId); setReleaseIdentity({ status: 'unavailable' }); }
      }
    })();
    return () => { active = false; window.clearTimeout(timeoutId); controller.abort(); };
  }, [isOpen]);

  // 外部サービス連携（MCP）は、構成が有効な場合だけ項目を表示する。
  // 未構成のまま項目を出すと「準備中」への行き止まりになるため、状態を
  // 確認できるまでは出さない（仕組み自体は維持し、有効になれば現れる）。
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    let active = true;
    setMcpConfigured(false);
    void (async () => {
      try {
        const response = await fetch('/api/mcp/status', { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) return;
        const payload: unknown = await response.json();
        if (active && payload && typeof payload === 'object' && (payload as { configured?: unknown }).configured === true) setMcpConfigured(true);
      } catch { /* 未構成・到達不能の場合は項目を表示しない */ }
    })();
    return () => { active = false; controller.abort(); };
  }, [isOpen]);

  const update = (patch: Partial<Settings>) => updateSettings({ ...settings, ...patch });
  const stopPointer = (event: React.SyntheticEvent) => { event.stopPropagation(); };
  const copyReleaseSha = async () => {
    if (releaseIdentity.status !== 'ready') return;
    setCopyStatus('idle');
    try { await navigator.clipboard.writeText(releaseIdentity.sha); setCopyStatus('success'); }
    catch { setCopyStatus('error'); }
  };
  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try { await onImportHistory(file); setHistoryStatus({ kind: 'success', message: t.historyImported }); }
    catch (error) { setHistoryStatus({ kind: 'error', message: error instanceof Error ? error.message : t.historyImportFailed }); }
  };
  const resetHistory = () => { onResetHistory(); setHistoryStatus({ kind: 'success', message: t.historyCleared }); };
  const settingsTabs: SettingsTab[] = ['appearance', 'conversation', 'connection'];
  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    // A newly shown panel starts at its top, under the sticky header.
    const region = scrollRegionRef.current;
    if (region && typeof region.scrollTo === 'function') region.scrollTo({ top: 0 });
  };
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % settingsTabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index + settingsTabs.length - 1) % settingsTabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = settingsTabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(settingsTabs[nextIndex]);
    tabRefs.current[nextIndex]?.focus();
  };

  const handleBackdropPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[70] flex min-h-0 items-center justify-center overflow-hidden p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-title"
          aria-describedby="settings-description"
          onPointerDown={handleBackdropPointerDown}
          style={{
            paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
            paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
            paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
            paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
          }}
        >
          {/* No fade-in from opacity 0 (external inspection P0,
              2026-12-16, "settings white screen"): starting both the
              scrim and the modal fully transparent left a blank
              cream/white screen until the animation's first frames
              ran, which slow devices and immediate screenshots read
              as an empty page. The modal is visible from the first
              frame; only the exit fade remains. */}
          <motion.div initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="origin-dialog-overlay pointer-events-none absolute inset-0" aria-hidden="true" />
          <motion.div data-testid="settings-modal" initial={false} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} className="origin-surface relative flex max-h-[calc(100dvh-1.5rem)] w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border sm:max-h-[calc(100dvh-2rem)]" onPointerDown={stopPointer} style={{ overscrollBehavior: 'contain' }}>
            <div ref={scrollRegionRef} data-testid="settings-scroll-region" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {/* The dialog header lives inside the scroll region as a
                  sticky bar (external evaluation fix batch 2,
                  2026-11-25): as a sibling above the region, the
                  region's first visible line could stop mid-glyph
                  against the header divider whenever the scroll
                  position landed between lines (measured at the
                  scroll bottom in the 2026-11-25 inspection). Sticky
                  inside the region, a half-scrolled line passes under
                  the opaque bar instead of being bisected by it, and
                  the region's scroll-padding-top (index.css) is set
                  to the bar's measured height so rows revealed by
                  focus or scrollIntoView stop clear below it. */}
              {/* UI/UX再検査（2026-12-26）：分類タブバーもスクロールで
                  消えないよう、sticky top-0 のヘッダー内に収める。
                  タブバー単独を top:0 にするとヘッダーと重なり、
                  ヘッダー高さ分ずらすと説明文の折り返しで高さが
                  変わる画面幅で隙間・重なりが出るため、一体化が正。 */}
              <div className="origin-settings-sticky-header sticky top-0 z-10 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-5 pb-3 pt-4">
                <div className="flex items-center justify-between">
                <div><h2 id="settings-title" className="text-base font-bold">{t.settings}</h2><p id="settings-description" className="origin-muted mt-1 text-[13px]">{t.settingsDescription}</p></div>
                <button ref={closeButtonRef} type="button" onClick={(event) => { stopPointer(event); onClose(); }} data-testid="close-settings-button" data-gesture-allow="settings-close" data-gesture-action="close" aria-label={t.closeSettings} className="origin-secondary-button origin-close-button"><X aria-hidden="true" size={18} /></button>
                </div>
              {/* The bottom padding also sets where a scroll to the
                  very bottom stops (external evaluation fix batch 3,
                  2026-11-25): with pb-8 the max-scroll stop left the
                  personalization empty-state line bisected by the
                  sticky bar (measured 2px of the line hidden at
                  1280px, 10px at 390px). pb-5 (20px) moves the stop
                  so the bar's bottom edge lands in the gap between
                  the section heading and that line on PC (heading
                  bottom 98.1px vs bar bottom 100.09px, line top
                  110.1px) and the line still clears the bar on
                  mobile (line top 98.09px vs bar bottom 96.09px):
                  no text line is cut at the bottom stop on either
                  form. Reveal stops are unaffected: they are
                  governed by the region's scroll-padding-top. */}
              {/* UI/UX P1-3（2026-12-24）：従来の目次チップ列を
                  「見た目／会話／連携・安全」の3分類タブへ置き換える。
                  左右キー・Home・End で移動でき、選択中のタブは
                  aria-selected と塗りで示す（roving tabindex）。 */}
              <div role="tablist" aria-label={settings.language === 'ja' ? '設定の分類' : 'Settings categories'} className="origin-settings-tabbar grid grid-cols-3 gap-1.5 pt-3">
                {([
                  ['appearance', settings.language === 'ja' ? '見た目' : 'Appearance'],
                  ['conversation', settings.language === 'ja' ? '会話' : 'Conversation'],
                  ['connection', settings.language === 'ja' ? '連携・安全' : 'Connections & safety'],
                ] as const).map(([tabId, label], index) => {
                  const selected = activeTab === tabId;
                  return (
                    <button
                      key={tabId}
                      ref={(element) => { tabRefs.current[index] = element; }}
                      type="button"
                      role="tab"
                      id={`settings-tab-${tabId}`}
                      aria-selected={selected}
                      aria-controls={`settings-panel-${tabId}`}
                      tabIndex={selected ? 0 : -1}
                      data-testid={`settings-tab-${tabId}`}
                      onClick={(event) => { stopPointer(event); selectTab(tabId); }}
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                      className={cn('flex min-h-11 items-center justify-center rounded-full border px-1 py-1 text-center text-[13px] font-bold leading-tight transition', settings.language === 'ja' && 'whitespace-nowrap', selected ? 'origin-primary-button border-transparent' : 'origin-secondary-button')}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              </div>
              <div className="p-5 pb-5">
              <div role="tabpanel" id="settings-panel-appearance" aria-labelledby="settings-tab-appearance" hidden={activeTab !== 'appearance'} className="space-y-6">
              <section aria-labelledby="language-heading" className="space-y-3"><h3 id="language-heading" className="flex items-center gap-2 text-sm font-bold"><Globe className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />{t.languageHeading}</h3><div className="grid grid-cols-2 gap-2">{[{ id: 'ja', label: t.languageJapanese }, { id: 'en', label: t.languageEnglish }].map((language) => { const selected = settings.language === language.id; return <button type="button" key={language.id} onClick={(event) => { stopPointer(event); update({ language: language.id as Settings['language'] }); }} aria-pressed={selected} style={{ minHeight: 48 }} className={cn('flex min-h-12 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition', selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button')}>{selected && <Check className="h-4 w-4" aria-hidden="true" />}{language.label}</button>; })}</div></section>
              <section aria-labelledby="appearance-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5"><h3 id="appearance-heading" className="text-sm font-bold">{t.appearanceHeading}</h3><div className="grid grid-cols-3 gap-2">{[{ id: 'light', label: t.themeLight, icon: Sun }, { id: 'dark', label: t.themeDark, icon: Moon }, { id: 'system', label: t.themeSystem, icon: Laptop }].map((theme) => { const selected = selectedTheme === theme.id; return <button type="button" key={theme.id} onClick={(event) => { stopPointer(event); update({ selectedTheme: theme.id as Settings['selectedTheme'] }); }} aria-pressed={selected} style={{ minHeight: 48 }} className={cn('flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-1 py-1 text-[13px] font-semibold transition', selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button')}><theme.icon className="h-4 w-4" aria-hidden="true" />{theme.label}</button>; })}</div><p className="origin-muted text-[13px] leading-5">{t.systemThemeDescription}</p></section>
              <section data-testid="origin-design-theme-section" aria-labelledby="design-theme-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5"><h3 id="design-theme-heading" className="text-sm font-bold">{settings.language === 'ja' ? '見た目のテーマ' : 'Visual theme'}</h3><div role="group" aria-labelledby="design-theme-heading" className="grid grid-cols-3 gap-2">{([{ id: 'minimal', label: settings.language === 'ja' ? 'ミニマル' : 'Minimal' }, { id: 'luxury', label: settings.language === 'ja' ? 'ラグジュアリー' : 'Luxury' }, { id: 'glass', label: settings.language === 'ja' ? 'グラス' : 'Glass' }] as const).map((theme) => <button type="button" key={theme.id} data-testid={`design-theme-${theme.id}`} aria-pressed={selectedDesignTheme === theme.id} onClick={(event) => { stopPointer(event); update({ designTheme: theme.id }); }} style={{ minHeight: 48 }} className={cn('flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-1 py-1 text-[13px] font-semibold transition', selectedDesignTheme === theme.id ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button')}>{theme.label}</button>)}</div><p className="origin-muted text-[13px] leading-5">{settings.language === 'ja' ? '成果物のプレビューにも、同じデザインがすぐに反映されます。' : 'Artifact previews immediately reflect the same design.'}</p></section>
              <MarosukeCustomizeSettings />
              </div>
              <div role="tabpanel" id="settings-panel-conversation" aria-labelledby="settings-tab-conversation" hidden={activeTab !== 'conversation'} className="space-y-6">
              <section aria-labelledby="history-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5"><h3 id="history-heading" className="text-sm font-bold">{t.historyHeading}</h3><p className="origin-muted text-[13px] leading-5">{t.historyCount(savedConversationCount)}</p><input ref={importInputRef} type="file" accept="application/json,.json" tabIndex={-1} className="sr-only" aria-label={t.historyFileLabel} onChange={(event) => void handleImport(event)} /><div className="flex flex-wrap gap-2"><button type="button" onClick={(event) => { stopPointer(event); onExportHistory(); }} className="origin-secondary-button inline-flex min-h-12 flex-[1_1_auto] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-center text-sm font-semibold"><Download className="h-4 w-4 shrink-0" aria-hidden="true" />{t.exportHistory}</button><button type="button" onClick={(event) => { stopPointer(event); importInputRef.current?.click(); }} className="origin-secondary-button inline-flex min-h-12 flex-[1_1_auto] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-center text-sm font-semibold"><Upload className="h-4 w-4 shrink-0" aria-hidden="true" />{t.importHistory}</button><button type="button" onClick={(event) => { stopPointer(event); resetHistory(); }} className="origin-secondary-button inline-flex min-h-12 flex-[1_1_auto] items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-center text-sm font-semibold"><RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />{t.clearHistory}</button></div><p className="origin-muted text-[13px] leading-5">{t.historyResetNote}</p><p role="status" aria-live="polite" className={cn('text-sm leading-5', historyStatus.kind === 'error' ? 'text-[var(--danger)]' : 'origin-muted')}>{historyStatus.kind === 'idle' ? t.portableHistoryNotice : historyStatus.message}</p></section>
              <PersonalizationSettings language={settings.language} enabled={settings.personalizationEnabled !== false} onToggleEnabled={(next) => update({ personalizationEnabled: next })} alterEgoEnabled={settings.alterEgoEnabled === true} onToggleAlterEgo={(next) => update({ alterEgoEnabled: next })} alterEgoPersona={settings.alterEgoPersona} onChangeAlterEgoPersona={(next) => update({ alterEgoPersona: next })} sourceSessionIds={sourceSessionIds} onOpenSourceSession={onOpenSourceSession} />
              <VoiceOutputSettings language={settings.language} />
              </div>
              <div role="tabpanel" id="settings-panel-connection" aria-labelledby="settings-tab-connection" hidden={activeTab !== 'connection'} className="space-y-6">
              <LocationSettings language={settings.language} enabled={settings.useCurrentLocationEnabled === true} onToggle={(next) => update({ useCurrentLocationEnabled: next })} />
              <OwnerLoginSettings language={settings.language} />
              {/* 2つのキー節への案内。キーの注意書き（ORIGIN専用／
                  APIキーではない／保存されない）の正本は「コード実行」
                  の節の1箇所に一本化した（品質検査 Q6-15 の是正、
                  2026-11-28）。ここ・管理者キーの節・安全節は参照文
                  のみとし、注意書きを重複させない。 */}
              <p className="border-t border-[var(--border-default)] pt-5 origin-muted text-[13px] leading-5">{t.originKeysNote}</p>
              <section aria-labelledby="coding-execution-heading" className="space-y-3">
                <h3 id="coding-execution-heading" className="text-sm font-bold">{settings.language === 'ja' ? 'コード実行' : 'Code execution'}</h3>
                <p className="origin-muted text-[13px] leading-5">{settings.language === 'ja' ? 'コードの作成・変更を実行するためのキーです。これはAPIキーではありません。通常のチャットや調べものには不要です。入力したキーは保存されず、このアプリを開いている間だけ使われます。キーは公開サービスで発行されるものではなく、この ORIGIN を管理している人がサーバー側に設定した実行キーと同じ値を入力します。使える範囲は、ORIGIN の決められた対象へのコード作成・変更だけです。' : 'This key runs code creation and changes. It is not an API key. It is not needed for regular chat or research. The key is never saved and is only used while this app is open. The key is not issued by any public service: enter the same value as the execution key configured on the server side by the person managing this ORIGIN. It only authorizes code creation and changes against ORIGIN\'s fixed coding target.'}</p>
                <div>
                  <label htmlFor="settings-coding-key" className="text-[13px] font-semibold">{settings.language === 'ja' ? '実行キー' : 'Execution key'}</label>
                  <input id="settings-coding-key" type="password" autoComplete="off" value={codingKey} onChange={(event) => setSessionCredential('coding', event.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-sm" />
                </div>
              </section>
              {/* 管理者キーの節はコード実行の節と隣接させる（同上、
                  案B）。ラベル「管理者キー」はオーナー決定で現行維持。 */}
              <details className="border-t border-[var(--border-default)] pt-5">
                <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">{settings.language === 'ja' ? '管理者キー' : 'Administrator key'}</summary>
                <p className="origin-muted text-[13px] leading-5">{settings.language === 'ja' ? '管理者として作成された作業を、エージェント画面に表示・操作するためのキーです。通常の利用では使いません。キーの注意書きは「コード実行」の説明をご覧ください。' : 'This key shows and operates administrator-created work on the agent screen. It is not used in regular use. See the note under "Code execution" for how this key works.'}</p>
                <div className="mt-3">
                  <label htmlFor="settings-admin-key" className="text-[13px] font-semibold">{settings.language === 'ja' ? '管理者キー' : 'Administrator key'}</label>
                  <input id="settings-admin-key" type="password" autoComplete="off" value={adminKey} onChange={(event) => setSessionCredential('admin', event.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-sm" />
                </div>
              </details>
              {mcpConfigured && <details className="border-t border-[var(--border-default)] pt-5"><summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">{settings.language === 'ja' ? '外部サービス連携（設定・状態確認）' : 'Connected services (setup & status)'}</summary><p className="origin-muted -mt-1 mb-3 text-[13px] leading-5">{settings.language === 'ja' ? '必要な場合だけ設定します。通常の利用では変更不要です。' : 'Set this up only when needed. No changes are required for normal use.'}</p><McpConnectionsSettings language={settings.language} /></details>}
              <section data-testid="origin-execution-policy" aria-labelledby="safety-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5"><h3 id="safety-heading" className="flex items-center gap-2 text-sm font-bold"><ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />{t.safetyHeading}</h3><div className="rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-sm leading-6 text-[var(--accent-primary)]"><p className="font-bold">{t.freeOnlyTitle}</p><p className="mt-1 text-sm leading-5">{t.freeOnlyDescription}</p></div><p className="origin-muted text-[13px] leading-5">{t.secretWarning}</p><p className="origin-muted text-[13px] leading-5">{t.secretWarningException}</p></section>
              <details data-testid="release-identity" className="border-t border-[var(--border-default)] pt-5"><summary id="release-identity-heading" className="flex min-h-11 cursor-pointer items-center gap-2 py-3 text-sm font-bold"><Info className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />{t.technicalInformation}<ChevronRight className="release-identity__chevron ml-auto h-4 w-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" /></summary><section aria-labelledby="release-identity-heading" className="space-y-3"><div className="origin-surface-muted rounded-xl border p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><p className="origin-muted text-sm font-semibold">{t.releaseId}</p>{releaseIdentity.status === 'loading' && <p role="status" className="origin-muted mt-1 text-sm">{t.releaseChecking}</p>}{releaseIdentity.status === 'unavailable' && <p role="status" className="mt-1 text-sm font-semibold text-[var(--danger)]">{t.releaseUnavailable}</p>}{releaseIdentity.status === 'ready' && <code data-testid="release-sha-value" className="mt-1 block max-w-full break-all text-sm font-semibold">{showFullReleaseSha ? releaseIdentity.sha : `${releaseIdentity.sha.slice(0, 12)}…`}</code>}</div>{releaseIdentity.status === 'ready' && <div className="flex flex-wrap gap-2"><button type="button" onClick={(event) => { stopPointer(event); setShowFullReleaseSha((current) => !current); }} aria-expanded={showFullReleaseSha} className="origin-secondary-button min-h-12 whitespace-nowrap rounded-xl px-3 text-sm font-semibold">{showFullReleaseSha ? t.shortenReleaseId : t.showFullReleaseId}</button><button type="button" onClick={(event) => { stopPointer(event); void copyReleaseSha(); }} className="origin-secondary-button inline-flex min-h-12 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-sm font-semibold">{copyStatus === 'success' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}{copyStatus === 'success' ? t.copied : t.copy}</button></div>}</div><p aria-live="polite" className="origin-muted mt-2 text-[13px] leading-5">{copyStatus === 'error' ? t.releaseIdCopyFailed : t.releaseIdHelp}</p></div></section></details>
              {/* Bottom exit row (lane-6 full-page inspection, 2026-12-01;
                  owner report Q19-02): at the very bottom of a long
                  settings scroll there was no way out and no way back —
                  the table of contents scrolls away and the only close
                  button is the sticky header's. Whatever a device does
                  to the sticky bar, the bottom of the scroll now always
                  offers both: back to the top and close. The buttons
                  are ordinary tab stops at the end of the dialog's
                  keyboard order (external audit, 2026-12-11: visible
                  controls excluded from the tab order are a keyboard
                  accessibility defect; the row was pointer-only with
                  tabIndex -1 when it was added, which kept the old
                  wrap order but hid the exit from keyboard users).
                  Back-to-top hands focus back to the header's close
                  button, so focus never leaves the trap. */}
              </div>
              <div data-testid="settings-bottom-actions" className="mt-6 flex flex-wrap gap-2 border-t border-[var(--border-default)] pt-5">
                <button type="button" data-testid="settings-back-to-top" data-gesture-allow="settings-back-to-top" data-gesture-action="scroll" onClick={(event) => { stopPointer(event); scrollRegionRef.current?.scrollTo({ top: 0, behavior: 'smooth' }); closeButtonRef.current?.focus({ preventScroll: true }); }} className="origin-secondary-button inline-flex min-h-12 flex-[1_1_auto] items-center justify-center rounded-xl px-3 text-sm font-semibold">{settings.language === 'ja' ? 'トップへ戻る' : 'Back to top'}</button>
                <button type="button" data-testid="settings-close-bottom" data-gesture-allow="settings-close" data-gesture-action="close" onClick={(event) => { stopPointer(event); onClose(); }} className="origin-secondary-button inline-flex min-h-12 flex-[1_1_auto] items-center justify-center rounded-xl px-3 text-sm font-semibold">{settings.language === 'ja' ? '設定を閉じる' : 'Close settings'}</button>
              </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeft, X } from 'lucide-react';
import App, { HistoryDrawer } from '../../App';
import OriginBrandLockup from '../OriginBrandLockup';
import OriginSidebar from './OriginSidebar';
import OrinAiNewsPage from '../OrinAiNewsPage';
import OrinRemainingPage from '../OrinRemainingPage';
import type { OrinPanelWorkState } from '../OrinPanel';
import { ArtifactWorkspace } from '../../App';
import type { ArtifactBlock, ConversationMessage, ConversationSession, OriginImagePanelAvailability } from '../../App';
import type { Settings } from '../../types';
import type { OriginWorkspaceModeV31 } from './OriginWorkspaceModeV31';
import { AGENT_GUIDE_COPY } from '../agentGuideCopy';
import { resolveInputHandoff, withAttachmentNames } from '../inputHandoff';
import { OriginShellV66Nav, originShellV66Enabled, type OriginShellV66Screen } from './OriginShellV66';
import { OriginJarvisPreviewPanel } from './OriginJarvisPreview';
import { OriginJarvisIntakeCard } from './OriginJarvisIntakeCard';
import { jarvisDockDisplay } from '../../agent/originJarvisPreview';
import { JARVIS_CLOSE_SIDEBAR_EVENT, JARVIS_MINIMIZE_EVENT, JARVIS_OPEN_SIDEBAR_EVENT } from '../../agent/originJarvisGuideBridge';

const CodingJobWorkspace = lazy(() => import('./CodingWorkspaceV31'));
const CreativePanel = lazy(() => import('../CreativePanelV15'));
const AgentWorkspace = lazy(() => import('../AgentWorkspaceView'));

type MobileChatSurface = 'conversation' | 'artifact';

function workspaceLocation(): OriginWorkspaceModeV31 {
  const workspace = new URLSearchParams(window.location.search).get('workspace');
  if (workspace === 'agent' || workspace === 'coding' || workspace === 'ai-news' || workspace === 'remaining') return workspace;
  return 'chat';
}

const WORKSPACE_TITLES: Record<OriginWorkspaceModeV31, { ja: string; en: string }> = {
  chat: { ja: 'チャット', en: 'Chat' },
  agent: { ja: AGENT_GUIDE_COPY.sidebarLabel.ja, en: AGENT_GUIDE_COPY.sidebarLabel.en },
  coding: { ja: 'コード', en: 'Code' },
  'ai-news': { ja: 'AIニュース', en: 'AI news' },
  remaining: { ja: '残っている依頼', en: 'Remaining requests' },
};

type PersonalEditionAppProps = {
  settings?: Settings;
  onOpenSettings?: (section?: 'coding' | 'admin') => void;
  messages?: ConversationMessage[];
  sessions?: readonly ConversationSession[];
  artifacts?: readonly ArtifactBlock[];
  onArchiveSession?: (messages: readonly ConversationMessage[]) => void;
  onRestoreSession?: (session: ConversationSession) => void;
  onMessagesChange?: (messages: ConversationMessage[]) => void;
  onArtifactsChange?: (artifacts: ArtifactBlock[]) => void;
  onDeleteSession?: (session: ConversationSession) => void;
  onRenameSession?: (session: ConversationSession, title: string) => void;
  resetSignal?: number;
};

const PersonalEditionApp = React.memo(function PersonalEditionApp({
  settings,
  onOpenSettings,
  messages: parentMessages,
  sessions: parentSessions,
  artifacts: parentArtifacts,
  onArchiveSession: parentOnArchiveSession,
  onRestoreSession: parentOnRestoreSession,
  onMessagesChange: parentOnMessagesChange,
  onArtifactsChange: parentOnArtifactsChange,
  onDeleteSession: parentOnDeleteSession,
  onRenameSession: parentOnRenameSession,
  resetSignal = 0,
}: PersonalEditionAppProps) {
  const [messages, setMessages] = useState<ConversationMessage[]>(() => parentMessages ?? []);
  // 新規ロードの初期表示：作業画面（agent / coding 等）は従来どおり
  // チャットから始める（オーナー指示 2026-11-09、E2E が固定）。
  // ただしサイドバーの専用ページ（AIニュース／残っている依頼）だけは
  // URL から復元する — その方式のままだと、専用ページを再読み込み
  // したときに URL は ?workspace=ai-news のまま表示だけトップに
  // 戻る不整合が出たため（2026-11-25 本番チェックで実測）。
  // popstate の同期では従来どおり workspaceLocation が正本。
  const [workspace, setWorkspace] = useState<OriginWorkspaceModeV31>(() => {
    const initial = workspaceLocation();
    return initial === 'ai-news' || initial === 'remaining' ? initial : 'chat';
  });
  // コード画面の依頼文（引き継ぎ文＋未送信の編集）はシェルが保持する
  // （UIUX 状態保持 2026-11-27）。チャットの未送信下書きがシェルに
  // マウントされた App の状態として残るのと同じ流儀で、コード画面を
  // 離れて戻っても内容が消えないようにする。画面側は離脱時に最新の
  // 依頼文を onGoalChange で書き戻し、送信が受理されたら空になる。
  const [codingInitialGoal, setCodingInitialGoal] = useState('');
  // おまかせ画面の依頼文もシェルが保持する（UI/UX P0）。画面を
  // 離れて戻っても下書きが消えず、ホーム文は無条件に引き継ぐ。
  const [agentInitialGoal, setAgentInitialGoal] = useState('');
  // チャットの現在の下書き（サイドバー遷移時の引き継ぎ材料）。
  const chatDraftRef = useRef<{ text: string; attachmentNames: string[] }>({ text: '', attachmentNames: [] });
  // 行き先に別の下書きがあるときの上書き確認（無警告上書き禁止）。
  const [pendingHandoff, setPendingHandoff] = useState<{ target: 'agent' | 'coding'; incoming: string } | null>(null);
  // 「作る」は専用画面ではなく、会話のそばに開くパネルになった
  // （画面構成の移行・第3段）。null = 閉じている、文字列 = その依頼で開く。
  const [creativePanelRequest, setCreativePanelRequest] = useState<string | null>(null);
  const [mobileSurface, setMobileSurface] = useState<MobileChatSurface>('conversation');
  // 資料入口はチャット画面内の操作行だが、押した直後の見出しが
  // 「チャット」のままだと行き先と食い違って見える（日次巡回
  // 2026-12-26再発）。資料の下書きを入れた間だけ見出しを資料に
  // 合わせ、画面遷移（switchWorkspace）で必ず戻す。
  const [documentsTitleActive, setDocumentsTitleActive] = useState(false);
  // サイドバー（レイアウト設計 2026-11-16 の段階1）。既定は幅 1,280px
  // 以上で開く（設計メモ §5 判断点1の推奨）。開閉状態の端末内保存は段階3。
  const [sidebarOpen, setSidebarOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1280);
  // サイドバーの「新しい会話」は、App 内部のリセット処理を既存の
  // resetSignal 経路で起動するための加算カウンタ（親からの resetSignal
  // の意味は変えず、変化したときだけ App がリセットする性質を使う）。
  const [newConversationSignal, setNewConversationSignal] = useState(0);
  // 「残っている依頼」ページの材料（前景の作業・送信キュー）は
  // チャット側（App）が持つため、変化した時だけ受け取って保持する。
  // App はチャット以外の画面でも hidden でマウントされたままなので、
  // ページを開いた時も最新の材料が揃っている。
  const [orinWorkState, setOrinWorkState] = useState<OrinPanelWorkState>({
    foregroundItems: [],
    agentFallbackItem: null,
    queuedRequests: [],
  });
  const isEn = settings?.language === 'en';
  // 第66版シェル限定公開フラグ（?shell=v66 / ?shell=legacy で即時切り戻し）。
  // 既定は旧UI。背骨の導線だけを新シェル化し、回答・既存機能は従来経路のまま。
  const [shellV66] = useState(originShellV66Enabled);
  // JARVIS 読み取り専用・限定公開（?jarvis=preview のみ全面表示、既定OFF）。
  // 安全状態と表示状態は分離: 緊急停止ラッチは通常トップでも有効なまま
  // だが、通常トップでは小さい状態表示のみで全面パネルは出さない。
  const [jarvisDisplay, setJarvisDisplay] = useState(() => jarvisDockDisplay());
  // 第6版: 下部ナビの現在地は単一状態で持ち、サブ画面でも親タブを示す。
  const [shellScreen, setShellScreen] = useState<OriginShellV66Screen>('home');
  // 履歴の開閉はシェルが単一状態で持つ。上部ボタン・下部タブの
  // どちらから開いても現在地が一致し、ホーム・設定・Escで閉じる。
  const [historyOpen, setHistoryOpen] = useState(false);
  const handleHistoryOpenChange = useCallback((next: boolean) => {
    setHistoryOpen(next);
    setShellScreen(next ? 'history' : 'home');
  }, []);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);

  useEffect(() => {
    const sync = () => {
      setWorkspace(workspaceLocation());
      setDocumentsTitleActive(false);
      setCreativePanelRequest(null);
      setMobileSurface('conversation');
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const switchWorkspace = (next: OriginWorkspaceModeV31) => {
    const url = new URL(window.location.href);
    if (next === 'chat') url.searchParams.delete('workspace');
    else url.searchParams.set('workspace', next);
    window.history.pushState(null, '', url);
    setCreativePanelRequest(null);
    setMobileSurface('conversation');
    setDocumentsTitleActive(false);
    setWorkspace(next);
  };

  const chatDraftText = () => withAttachmentNames(chatDraftRef.current.text, chatDraftRef.current.attachmentNames, isEn ? 'en' : 'ja');
  const applyHandoff = (target: 'agent' | 'coding', incoming: string) => {
    const current = target === 'agent' ? agentInitialGoal : codingInitialGoal;
    const decision = resolveInputHandoff(current, incoming);
    if (decision.action === 'fill') {
      if (target === 'agent') setAgentInitialGoal(decision.value); else setCodingInitialGoal(decision.value);
      setPendingHandoff(null);
    } else if (decision.action === 'confirm-overwrite') {
      setPendingHandoff({ target, incoming: decision.incoming });
    } else {
      setPendingHandoff(null);
    }
  };
  const openCodingWorkspace = (goal?: string) => {
    // 入力引き継ぎ無条件化（UI/UX P0）：引数なしの遷移でも現在の
    // チャット下書きを運ぶ。行き先の下書きと違う場合は確認を出す。
    applyHandoff('coding', goal ?? chatDraftText());
    switchWorkspace('coding');
  };
  const openAgentWorkspace = (goal?: string) => {
    applyHandoff('agent', goal ?? chatDraftText());
    switchWorkspace('agent');
  };

  // 「作る」は画面遷移ではなく、会話のそばにパネルを開く（項目名は維持）。
  const openCreativePanel = (request?: string) => {
    // ホーム文を無条件に引き継ぐ（UI/UX P0）。
    setCreativePanelRequest((request ?? chatDraftText()).trim().slice(0, 4000));
  };

  const toggleSidebar = useCallback(() => setSidebarOpen((value) => !value), []);
  // JARVISガイドがサイドバー内の対象（設定）を示すとき、閉じたサイドバーを
  // 開いて対象を見える状態にする（対象自体は押さない）。
  useEffect(() => {
    const open = () => setSidebarOpen(true);
    window.addEventListener(JARVIS_OPEN_SIDEBAR_EVENT, open);
    return () => window.removeEventListener(JARVIS_OPEN_SIDEBAR_EVENT, open);
  }, []);
  // 通常質問の送信（JARVIS_MINIMIZE_EVENT）では、ドロワー方式の
  // サイドバーとスクリムのぼかしが回答を覆わないよう閉じる
  // （2026-12-23 Preview実測）。プッシュ式（1024px以上）はぼかしが
  // ないため開いたままにする。承認待ち・停止中の安全表示はドック側が
  // 保持し、この開閉では消えない。
  useEffect(() => {
    const closeIfOverlay = () => {
      if (window.innerWidth < 1024) setSidebarOpen(false);
    };
    window.addEventListener(JARVIS_MINIMIZE_EVENT, closeIfOverlay);
    // 設定以外のガイドでも同じく閉じる（履歴・拒否文がぼかしに覆われない）。
    window.addEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, closeIfOverlay);
    return () => {
      window.removeEventListener(JARVIS_MINIMIZE_EVENT, closeIfOverlay);
      window.removeEventListener(JARVIS_CLOSE_SIDEBAR_EVENT, closeIfOverlay);
    };
  }, []);
  // ドロワー方式（1,024px 未満）では行き先を選んだらドロワーを閉じる。
  // プッシュ式（PC）では開いたままにする。
  const closeSidebarIfOverlay = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setSidebarOpen(false);
  }, []);
  const handleSidebarNavigate = (mode: OriginWorkspaceModeV31) => {
    // サイドバーからでも現在の下書きを引き継ぐ（UI/UX P0）。
    if (mode === 'agent') openAgentWorkspace();
    else if (mode === 'coding') openCodingWorkspace();
    else switchWorkspace(mode);
    closeSidebarIfOverlay();
  };
  const handleSidebarNewConversation = () => {
    switchWorkspace('chat');
    setNewConversationSignal((value) => value + 1);
    closeSidebarIfOverlay();
  };
  // ロゴを押したらトップ画面へ（2026-12-16 オーナー指示）。
  // 行き先は「新しい会話」と同一：チャット画面へ遷移し、現在の
  // 会話は履歴へ保存したうえで初期画面に戻る。
  const handleGoHome = handleSidebarNewConversation;
  const handleSidebarOpenSettings = () => {
    onOpenSettings?.();
    closeSidebarIfOverlay();
  };
  // サイドバーの画像項目（デザイン是正バッチ6、仕様B）：チャットへ
  // 遷移し、画像生成パネルを開く要求を信号で App へ渡す。パネルの
  // 開閉状態と可否の材料は App 側にあるため、開く要求は信号、
  // 可否は App からの通知（onImagePanelAvailabilityChange）で受ける。
  const [imagePanelSignal, setImagePanelSignal] = useState(0);
  const [imagePanelAvailability, setImagePanelAvailability] = useState<OriginImagePanelAvailability>({ disabled: false, reason: null });
  const handleSidebarOpenImage = () => {
    switchWorkspace('chat');
    setImagePanelSignal((value) => value + 1);
    closeSidebarIfOverlay();
  };
  // サイドバーの「できること」（外部監査⑥、2026-12-07）：機能の
  // 一覧はオリンパネルのタブ内にしか無く、ホーム／サイドバーから
  // 辿れなかった。画像と同じ信号方式で、チャットへ遷移してパネル
  // を「できること」タブで開く。
  const [featureCatalogSignal, setFeatureCatalogSignal] = useState(0);
  const handleSidebarOpenFeatureCatalog = () => {
    switchWorkspace('chat');
    setFeatureCatalogSignal((value) => value + 1);
    closeSidebarIfOverlay();
  };

  // サイドバーの資料項目（週次品質検査 第3回 欠陥#7）：チャットへ
  // 遷移し、資料の下書きを入れる要求を信号で App へ渡す。画像項目
  // と同じ信号方式。
  const [documentsSignal, setDocumentsSignal] = useState(0);
  const handleSidebarOpenDocuments = () => {
    switchWorkspace('chat');
    setDocumentsTitleActive(true);
    setDocumentsSignal((value) => value + 1);
    closeSidebarIfOverlay();
  };

  // 成果物の導線（外部検査P0、2026-12-16）：サイドバーの「成果物」
  // と履歴ドロワーの成果物行から、選んだ成果物をワークスペースで
  // 開けるようにする。従来は履歴検索で見つけても onOpenArtifact が
  // 未配線で行き止まり、最新以外の成果物へ辿る道が無かった。
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactBlock | null>(null);
  const [artifactListOpen, setArtifactListOpen] = useState(false);
  const handleSidebarOpenArtifacts = () => {
    switchWorkspace('chat');
    setArtifactListOpen(true);
    closeSidebarIfOverlay();
  };
  const handleOpenArtifact = (artifact: ArtifactBlock) => {
    switchWorkspace('chat');
    setSelectedArtifact(artifact);
    setArtifactListOpen(false);
    setMobileSurface('artifact');
  };

  const [artifacts, setArtifacts] = useState<ArtifactBlock[]>(() => [...(parentArtifacts ?? [])]);
  useEffect(() => { if (parentMessages) setMessages(parentMessages); }, [parentMessages]);
  useEffect(() => { if (parentArtifacts) setArtifacts([...parentArtifacts]); }, [parentArtifacts]);

  const effectiveSessions = parentSessions ?? [];
  const latestArtifact = artifacts.at(-1) ?? null;
  const handleMessagesChange = useCallback((nextMessages: ConversationMessage[]) => { setMessages(nextMessages); parentOnMessagesChange?.(nextMessages); }, [parentOnMessagesChange]);
  const handleArtifactsChange = useCallback((nextArtifacts: ArtifactBlock[]) => { setArtifacts(nextArtifacts); parentOnArtifactsChange?.(nextArtifacts); }, [parentOnArtifactsChange]);
  const handleArtifactRevision = useCallback((next: ArtifactBlock) => {
    setSelectedArtifact((current) => (current && current.id === next.id ? next : current));
    setArtifacts((current) => {
      const updated = current.map((artifact) => artifact.id === next.id ? next : artifact);
      parentOnArtifactsChange?.(updated);
      return updated;
    });
  }, [parentOnArtifactsChange]);
  // 「作る」パネルで生成された成果物を会話の成果物として取り込む。
  // 同じ検証済みバイト（同じID）の再生成は重複させず置き換える。
  const handleCreativeArtifactCreated = useCallback((next: ArtifactBlock) => {
    setArtifacts((current) => {
      const updated = current.some((artifact) => artifact.id === next.id)
        ? current.map((artifact) => artifact.id === next.id ? next : artifact)
        : [...current, next];
      parentOnArtifactsChange?.(updated);
      return updated;
    });
  }, [parentOnArtifactsChange]);
  const handleArchiveSession = useCallback((nextMessages: readonly ConversationMessage[]) => { parentOnArchiveSession?.(nextMessages); }, [parentOnArchiveSession]);
  const handleRestoreSession = useCallback((session: ConversationSession) => {
    const restored = session.messages.map((message) => ({ ...message }));
    setMessages(restored);
    parentOnRestoreSession?.(session);
    parentOnMessagesChange?.(restored);
  }, [parentOnMessagesChange, parentOnRestoreSession]);
  // シェルのヘッダーの履歴ドロワーからの復元（仕様A §2.2）：チャット
  // 以外の画面から復元した場合は、復元した会話が見えるようチャット
  // 画面へ遷移する。
  const handleHeaderRestoreSession = (session: ConversationSession) => {
    handleRestoreSession(session);
    if (workspace !== 'chat') switchWorkspace('chat');
  };

  return <div className={`origin-personal-shell flex h-[100dvh] min-h-0 w-full overflow-hidden${shellV66 ? ' origin-shell-v66' : ''}`}>
    {/* Skip link (design fix C-2, 2026-11-27; WCAG 2.4.1): it must be
        the first focusable element in tab order, so it sits before
        the sidebar in DOM order — not after it (the previous place
        made it 9th). Chat-only: the target #origin-main is the chat
        view's main element; other workspaces have their own scroll
        regions and no such target. The link is visually hidden until
        focus (index.css), so the move changes nothing on screen. */}
    {workspace === 'chat' && <a href="#origin-main" data-gesture-allow="skip-to-main" data-gesture-action="navigate" className="origin-skip-link">{isEn ? 'Skip to main content' : 'メインコンテンツへスキップ'}</a>}
    <OriginSidebar open={sidebarOpen} workspace={workspace} isEn={isEn} onClose={() => setSidebarOpen(false)} onNavigate={handleSidebarNavigate} onNewConversation={handleSidebarNewConversation} onGoHome={handleGoHome} onOpenSettings={onOpenSettings ? handleSidebarOpenSettings : undefined} onOpenImagePanel={handleSidebarOpenImage} imageUnavailableReason={imagePanelAvailability.reason} onOpenDocuments={handleSidebarOpenDocuments} documentsActive={workspace === 'chat' && documentsTitleActive} onOpenArtifacts={handleSidebarOpenArtifacts} onOpenFeatureCatalog={handleSidebarOpenFeatureCatalog} />
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    {/* 統一ヘッダー（デザイン是正バッチ6、仕様A）：全画面でシェルが
        1部品を描画する。構成は「開閉ボタン＋ロゴ＋画面タイトル」
        と「履歴ボタン」で、画面ごとに変わるのはタイトルの文言だけ
        （デザイン是正バッチ8、D3：チャットにもタイトルを出すよう
        統一し、タイトルの有無の差を無くした）。ロゴはサイドバーが
        1024px 以上で開いている間はサイドバー最上部が担うため隠す
        （チャット側の現行規則を全画面へ拡張）。履歴ドロワーはこの
        ヘッダーを基準に開く。 */}
    <header data-testid="origin-shell-header" className="origin-header relative flex min-h-14 shrink-0 items-center border-b px-3 backdrop-blur-md sm:px-4">
      <div className="flex w-full items-center gap-2">
        <button type="button" data-gesture-allow="sidebar-toggle" data-gesture-action="toggle" data-testid="sidebar-toggle" aria-label={sidebarOpen ? (isEn ? 'Close sidebar' : 'サイドバーを閉じる') : (isEn ? 'Open sidebar' : 'サイドバーを開く')} aria-expanded={sidebarOpen} onClick={toggleSidebar} className="origin-secondary-button inline-flex h-11 min-h-11 w-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap px-0 text-sm font-semibold"><PanelLeft aria-hidden="true" size={18} strokeWidth={1.9} /></button>
        <button
          type="button"
          data-testid="origin-logo-home"
          data-gesture-allow="logo-home" data-gesture-action="navigate"
          aria-label={isEn ? 'ORIGIN back to top' : 'ORIGIN トップ画面へ戻る'}
          title={isEn ? 'Back to top' : 'トップ画面へ戻る'}
          onClick={handleGoHome}
          className={`${sidebarOpen ? 'lg:hidden ' : ''}${workspace === 'chat' && documentsTitleActive ? 'max-[639px]:hidden ' : ''}inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-xl px-1 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]`}
        >
          <OriginBrandLockup decorative />
        </button>
        {/* flex-1（flex-basis:0）が必須：index.css の旧ヘッダー規則
            `.origin-header > div > span { flex-shrink: 0 }` が効くため、
            basis:auto のままだと長い画面名（ピクセルにおまかせ）が
            縮まず、320px で履歴ボタンが画面外へ押し出される
            （PR #1976 CI、full-interaction mobile-320 実測364.6px）。 */}
        <span className="min-w-0 flex-1 truncate text-sm font-bold">{isEn ? WORKSPACE_TITLES[workspace].en : WORKSPACE_TITLES[workspace].ja}</span>
        {/* 資料作成モードチップ（デザインP1）：見出しを合成状態で差し替えず、
            モードであることと解除方法をチップで示す。解除しても入力欄の
            下書きは消さない。640px未満ではロゴを畳み、ラベルは短縮形
            （資料／Docs）にして320pxでも履歴ボタンを画面内に収める。
            全文は読み上げ用に残す。 */}
        {workspace === 'chat' && documentsTitleActive && (
          <span data-testid="documents-mode-chip" role="status" className="origin-surface-muted inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full py-1 pl-3 pr-1 text-sm">
            <span className="sr-only whitespace-nowrap font-semibold min-[640px]:not-sr-only">{isEn ? 'Documents mode' : '資料作成モード'}</span>
            <span aria-hidden="true" className="whitespace-nowrap font-semibold min-[640px]:hidden">{isEn ? 'Docs' : '資料'}</span>
            <button type="button" data-testid="documents-mode-chip-close" aria-label={isEn ? 'Exit documents mode' : '資料作成モードを外す'} title={isEn ? 'Exit documents mode' : '資料作成モードを外す'} onClick={() => setDocumentsTitleActive(false)} className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full px-2 text-sm font-semibold"><X aria-hidden="true" size={18} /></button>
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap sm:gap-2">
          <HistoryDrawer sessions={effectiveSessions} currentMessages={messages} artifacts={artifacts} onRestoreSession={handleHeaderRestoreSession} onOpenArtifact={handleOpenArtifact} onDeleteSession={parentOnDeleteSession} onRenameSession={parentOnRenameSession} language={settings?.language ?? 'ja'} open={shellV66 ? historyOpen : undefined} onOpenChange={shellV66 ? handleHistoryOpenChange : undefined} fullView={shellV66} />
        </div>
      </div>
    </header>

    {/* Mobile conversation/artifact switch (lane-6 fix, 2026-12-01;
        owner report Q19-03): the original bar (2026-09-17) was two
        full-width 44px buttons in the pre-refinement button style,
        left untouched while the shell around it was refined — it read
        as a step backwards and permanently taxed vertical space
        whenever an artifact existed. The switch now renders as a slim
        segmented pill in the approved chip spec (36px visual height,
        999px radius, 13px text, hairline border), centered under the
        shell header. The buttons themselves keep a 44px tap height
        (the release gate's minimum for form controls); only the
        visible pill inside is 36px. Behaviour, conditions (chat +
        artifact present + below the md breakpoint) and the tab
        semantics are unchanged. */}
    {workspace === 'chat' && (selectedArtifact ?? latestArtifact) && <div className="flex shrink-0 justify-center border-b px-3 py-1 md:hidden">
      <div role="tablist" aria-label="モバイルChat表示" className="inline-flex">
        <button type="button" data-gesture-allow="tab:conversation" data-gesture-action="navigate" role="tab" aria-selected={mobileSurface === 'conversation'} onClick={() => setMobileSurface('conversation')} className="flex h-11 min-h-11 items-center justify-center px-0.5"><span className={`inline-flex h-9 items-center rounded-full border px-4 text-sm font-semibold ${mobileSurface === 'conversation' ? 'origin-primary-button border-transparent' : 'border-[var(--border-default)] text-[var(--text-secondary)]'}`}>会話</span></button>
        <button type="button" data-gesture-allow="tab:artifact" data-gesture-action="navigate" role="tab" aria-selected={mobileSurface === 'artifact'} onClick={() => setMobileSurface('artifact')} className="flex h-11 min-h-11 items-center justify-center px-0.5"><span className={`inline-flex h-9 items-center rounded-full border px-4 text-sm font-semibold ${mobileSurface === 'artifact' ? 'origin-primary-button border-transparent' : 'border-[var(--border-default)] text-[var(--text-secondary)]'}`}>成果物</span></button>
      </div>
    </div>}

    {pendingHandoff && (workspace === pendingHandoff.target) && <div data-testid="origin-handoff-confirm" role="alert" className="origin-surface-muted flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm sm:px-4">
      <span className="min-w-0 font-semibold">{isEn ? 'You have a different draft here. Replace it with the text you wrote in chat?' : 'この画面には別の下書きがあります。チャットで書いた文章に置き換えますか？'}</span>
      <span className="flex shrink-0 gap-2">
        <button type="button" data-testid="origin-handoff-replace" onClick={() => { if (pendingHandoff.target === 'agent') setAgentInitialGoal(pendingHandoff.incoming); else setCodingInitialGoal(pendingHandoff.incoming); setPendingHandoff(null); }} className="origin-primary-button min-h-11 px-3 text-sm font-semibold">{isEn ? 'Replace' : '置き換える'}</button>
        <button type="button" data-testid="origin-handoff-keep" onClick={() => setPendingHandoff(null)} className="origin-secondary-button min-h-11 px-3 text-sm font-semibold">{isEn ? 'Keep current draft' : '今の下書きを残す'}</button>
      </span>
    </div>}
    <div className="min-h-0 flex-1 overflow-hidden">
      <div className="h-full min-h-0" hidden={workspace !== 'chat'}>
        <App
          embedded
          onOpenSettings={onOpenSettings}
          onOpenAgent={openAgentWorkspace}
          onOpenCoding={openCodingWorkspace}
          onComposerDraftChange={(draft) => { chatDraftRef.current = draft; }}
          onOpenCreative={openCreativePanel}
          messages={messages}
          sessions={effectiveSessions}
          artifacts={artifacts}
          onArchiveSession={handleArchiveSession}
          onRestoreSession={handleRestoreSession}
          onMessagesChange={handleMessagesChange}
          onArtifactsChange={handleArtifactsChange}
          onDeleteSession={parentOnDeleteSession}
          onRenameSession={parentOnRenameSession}
          resetSignal={resetSignal + newConversationSignal}
          imagePanelSignal={imagePanelSignal}
          documentsSignal={documentsSignal}
          chatVisible={workspace === 'chat'}
          featureCatalogSignal={featureCatalogSignal}
          onImagePanelAvailabilityChange={setImagePanelAvailability}
          onOrinWorkStateChange={setOrinWorkState}
          onToggleSidebar={toggleSidebar}
          sidebarOpen={sidebarOpen}
          language={settings?.language ?? 'ja'}
          designTheme={settings?.designTheme ?? 'minimal'}
        />
      </div>

      {(selectedArtifact ?? latestArtifact) && <ArtifactWorkspace
        artifact={selectedArtifact ?? latestArtifact}
        artifacts={artifacts}
        isOpen={mobileSurface === 'artifact'}
        language={settings?.language ?? 'ja'}
        designTheme={settings?.designTheme ?? 'minimal'}
        isStreaming={false}
        onSteer={() => undefined}
        onClose={() => setMobileSurface('conversation')}
        onArtifactRevision={handleArtifactRevision}
      />}

      {workspace === 'agent' && <div className="h-full overflow-y-auto"><Suspense fallback={<p role="status">{settings?.language === 'en' ? 'Loading…' : 'おまかせを読み込んでいます…'}</p>}><AgentWorkspace initialGoal={agentInitialGoal} onGoalChange={setAgentInitialGoal} onOpenSettings={onOpenSettings} language={settings?.language ?? 'ja'} /></Suspense></div>}
      {workspace === 'coding' && <div className="h-full overflow-y-auto"><Suspense fallback={<p role="status">{settings?.language === 'en' ? 'Loading the code screen…' : 'コード画面を読み込んでいます…'}</p>}><CodingJobWorkspace initialGoal={codingInitialGoal} onGoalChange={setCodingInitialGoal} onOpenSettings={onOpenSettings} language={settings?.language ?? 'ja'} /></Suspense></div>}
      {workspace === 'ai-news' && <div className="h-full overflow-y-auto"><OrinAiNewsPage language={settings?.language ?? 'ja'} /></div>}
      {workspace === 'remaining' && <div className="h-full overflow-y-auto"><OrinRemainingPage language={settings?.language ?? 'ja'} foregroundItems={orinWorkState.foregroundItems} agentFallbackItem={orinWorkState.agentFallbackItem} queuedRequests={orinWorkState.queuedRequests} onOpenAgent={() => openAgentWorkspace()} onOpenChat={() => switchWorkspace('chat')} onOpenSettings={onOpenSettings} /></div>}
    </div>

    {/* JARVIS下部ドック（外部3者統合）: 主操作は下部親指圏、通常フローで重ねない。 */}
    {jarvisDisplay === 'full' && <OriginJarvisIntakeCard />}
    {jarvisDisplay === 'full' && <OriginJarvisPreviewPanel onRecovered={() => setJarvisDisplay(jarvisDockDisplay())} />}
    {jarvisDisplay === 'status' && (
      <p role="status" data-testid="jarvis-halt-status" className="origin-muted m-0 px-4 py-2 text-center text-xs">
        JARVISは緊急停止中です（承認は無効）。詳細と再開は
        <a href="/?jarvis=preview&jarvisUnified=1" className="underline">限定URL</a>
        で確認してください。
      </p>
    )}
    {shellV66 && <OriginShellV66Nav isEn={isEn} screen={historyOpen ? 'history' : shellScreen} onHome={() => { closeHistory(); setShellScreen('home'); handleGoHome(); }} onHistory={() => handleHistoryOpenChange(!historyOpen)} onSettings={onOpenSettings ? () => { closeHistory(); setShellScreen('settings'); handleSidebarOpenSettings(); } : undefined} />}

    {artifactListOpen && <div data-testid="artifact-list-panel" role="dialog" aria-modal="true" aria-label={isEn ? 'Artifacts' : '成果物'} className="origin-dialog-overlay fixed inset-0 z-[60] flex items-end justify-center p-3 sm:items-center sm:p-4">
      <section className="origin-surface flex max-h-[calc(100dvh-1.5rem)] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-default)] px-5 py-4">
          <div>
            <h2 className="m-0 text-base font-bold">{isEn ? 'Artifacts' : '成果物'}</h2>
            <p className="origin-muted m-0 mt-1 text-sm">{isEn ? 'Documents and pages you made on this device.' : 'この端末で作った資料やページです。'}</p>
          </div>
          <button type="button" data-testid="artifact-list-close" aria-label={isEn ? 'Close artifacts' : '成果物を閉じる'} onClick={() => setArtifactListOpen(false)} className="origin-secondary-button origin-close-button shrink-0"><X aria-hidden="true" size={18} /></button>
        </div>
        {artifacts.length > 0 ? <div className="grid min-h-0 gap-2 overflow-y-auto p-4">
          {[...artifacts].reverse().map((artifact, index) => <button key={artifact.id} type="button" data-testid={`artifact-list-item-${index}`} onClick={() => handleOpenArtifact(artifact)} className="origin-secondary-button min-h-11 min-w-0 px-3 py-2 text-left">
            <span className="block truncate text-sm font-semibold">{artifact.title}</span>
            <span className="origin-muted mt-1 block truncate text-sm">{isEn ? 'Open artifact' : '成果物を開く'}</span>
          </button>)}
        </div> : <div className="grid gap-3 p-5">
          <p className="origin-muted m-0 text-sm leading-6">{isEn ? 'No artifacts yet. Ask in chat, or start from "Make documents" and the finished file will appear here.' : '成果物はまだありません。チャットで頼むか、「資料を作る」から始めると、できあがったファイルがここに並びます。'}</p>
          <button type="button" data-testid="artifact-list-make-documents" onClick={() => { setArtifactListOpen(false); handleSidebarOpenDocuments(); }} className="origin-primary-button min-h-11 px-4 text-sm font-semibold">{isEn ? 'Make documents' : '資料を作る'}</button>
        </div>}
      </section>
    </div>}

    {workspace === 'chat' && creativePanelRequest !== null && <Suspense fallback={null}><CreativePanel initialRequest={creativePanelRequest} onClose={() => setCreativePanelRequest(null)} onArtifactCreated={handleCreativeArtifactCreated} /></Suspense>}
    </div>
  </div>;
});

export default PersonalEditionApp;

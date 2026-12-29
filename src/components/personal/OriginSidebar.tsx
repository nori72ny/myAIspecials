import { Bot, CodeXml, FileText, FolderOpen, ImagePlus, ListTodo, MessageSquare, Newspaper, PanelLeftClose, Plus, Settings, Sparkles } from 'lucide-react';
import OriginBrandLockup from '../OriginBrandLockup';
import type { OriginWorkspaceModeV31 } from './OriginWorkspaceModeV31';
import { AGENT_GUIDE_COPY } from '../agentGuideCopy';

/**
 * サイドバー（レイアウト設計 2026-11-16 の段階1：シェルの導入）。
 *
 * 置き場所は PersonalEditionApp のシェル階層で、中身は行き先だけに絞る：
 * ブランド／新しい会話／チャット・エージェント・コード／AIニュース・
 * 残っている依頼／設定。「AIニュース」と「残っている依頼」は
 * 2026-11-25 のオーナー指示でオリンパネルのタブから移設された。
 * 履歴はまだ入れない（シェルの統一ヘッダーの履歴ドロワーが担う）。
 * 「画像」は行き先（画面）としては置かず、「新しい会話」「設定」と
 * 同じ操作行として置く（デザイン是正バッチ6、仕様B。オーナー決定
 * 2026-11-12 の「画像生成は行き先ではない」は、画面として置かない
 * という意味で維持する）。押すとチャットへ遷移して画像生成パネルを
 * 開く。専用画面は作らない。
 *
 * 方式は幅で切り替える：1,024px 以上はプッシュ式（メイン領域が狭まる）、
 * 未満は左から重なるドロワー＋スクリム。開閉状態の端末内保存と、PC で
 * 開いたときのオリンの中央位置の調整は段階3で扱う。
 */
type OriginSidebarProps = {
  open: boolean;
  workspace: OriginWorkspaceModeV31;
  isEn: boolean;
  onClose: () => void;
  onNavigate: (mode: OriginWorkspaceModeV31) => void;
  onNewConversation: () => void;
  onGoHome?: () => void;
  onOpenSettings?: () => void;
  onOpenImagePanel: () => void;
  /** 「できること」操作行（外部監査⑥）：オリンパネルをカタログのタブで開く。 */
  onOpenFeatureCatalog: () => void;
  /** ＋メニューの「画像生成」と同一の無効条件（App から通知される）。 */
  imageUnavailableReason?: 'generating' | 'editing' | 'offline' | null;
  /** 資料の入口（週次品質検査 第3回 欠陥#7）：チャットへ移り、資料の
      下書きを入れる。 */
  onOpenDocuments: () => void;
  /** 資料の下書きを入れた直後は見出しと選択表示を資料に合わせる
      （日次巡回2026-12-27：見出し・選択色が「チャット」に残る）。 */
  documentsActive?: boolean;
  /** 成果物の入口（外部検査P0、2026-12-16「成果物導線欠落」）：
      作った成果物の一覧を開く。従来は履歴検索で見つけても開けず、
      サイドバーにも行き先が無かった。 */
  onOpenArtifacts: () => void;
};

const NAV_ITEMS: ReadonlyArray<{
  mode: OriginWorkspaceModeV31;
  ja: string;
  en: string;
  Icon: typeof MessageSquare;
}> = [
  { mode: 'chat', ja: 'チャット', en: 'Chat', Icon: MessageSquare },
  { mode: 'agent', ja: AGENT_GUIDE_COPY.sidebarLabel.ja, en: AGENT_GUIDE_COPY.sidebarLabel.en, Icon: Bot },
  { mode: 'coding', ja: 'コード', en: 'Code', Icon: CodeXml },
  { mode: 'ai-news', ja: 'AIニュース', en: 'AI news', Icon: Newspaper },
  { mode: 'remaining', ja: '残っている依頼', en: 'Remaining requests', Icon: ListTodo },
];

export default function OriginSidebar({
  open,
  workspace,
  isEn,
  onClose,
  onNavigate,
  onNewConversation,
  onGoHome,
  onOpenSettings,
  onOpenImagePanel,
  onOpenFeatureCatalog,
  imageUnavailableReason,
  onOpenDocuments,
  documentsActive = false,
  onOpenArtifacts,
}: OriginSidebarProps) {
  const imageDisabled = imageUnavailableReason === 'generating' || imageUnavailableReason === 'editing' || imageUnavailableReason === 'offline';
  const imageDisabledTitle = imageUnavailableReason === 'generating'
    ? (isEn ? 'Unavailable while a response is being generated' : '応答の生成中は使えません')
    : imageUnavailableReason === 'editing'
      ? (isEn ? 'Unavailable while an image is being edited' : '画像の編集中は使えません')
      : imageUnavailableReason === 'offline'
        ? (isEn ? 'Unavailable while offline' : 'オフラインのため使えません')
        : undefined;
  const renderNavItem = ({ mode, ja, en, Icon }: (typeof NAV_ITEMS)[number]) => {
    const active = workspace === mode && !(mode === 'chat' && documentsActive);
    return (
      <button
        key={mode}
        type="button"
        data-testid={`sidebar-nav-${mode}`}
        data-gesture-target={`nav:${mode}`} data-gesture-action="navigate"
        aria-current={active ? 'page' : undefined}
        onClick={() => onNavigate(mode)}
        className={`${
          active ? 'origin-nav-active' : 'origin-sidebar-item'
        } flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm`}
      >
        <Icon aria-hidden="true" size={18} strokeWidth={1.9} />
        {isEn ? en : ja}
      </button>
    );
  };
  return (
    <>
      {open && (
        <button
          type="button"
          data-testid="sidebar-scrim" data-gesture-allow="sidebar-scrim-close" data-gesture-action="close"
          aria-hidden="true"
          tabIndex={-1}
          onClick={onClose}
          className="origin-sidebar-scrim fixed inset-0 z-40 lg:hidden"
        />
      )}
      <aside
        data-testid="origin-sidebar"
        aria-label={isEn ? 'Sidebar' : 'サイドバー'}
        aria-hidden={!open}
        inert={!open}
        data-open={open}
        className={`origin-sidebar-safe-area origin-sidebar fixed inset-y-0 left-0 z-50 flex overflow-y-auto w-[232px] max-w-[85vw] flex-col border-r border-origin-border lg:static lg:z-auto lg:shrink-0 lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full lg:-ml-[232px]'
        }`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3">
          <button
            type="button"
            data-testid="sidebar-logo-home"
            data-gesture-allow="logo-home" data-gesture-action="navigate"
            aria-label={isEn ? 'ORIGIN back to top' : 'ORIGIN トップ画面へ戻る'}
            title={isEn ? 'Back to top' : 'トップ画面へ戻る'}
            onClick={onGoHome ?? onNewConversation}
            className="inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-xl px-1 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
          >
            <OriginBrandLockup decorative />
          </button>
          <button
            type="button"
            data-testid="sidebar-close" data-gesture-allow="sidebar-close" data-gesture-action="close"
            aria-label={isEn ? 'Close sidebar' : 'サイドバーを閉じる'}
            onClick={onClose}
            // Desktop keeps ONE sidebar toggle (external evaluation
            // fix, 2026-11-25): at lg the sidebar is a static column
            // and the main header's own toggle stays visible next to
            // it, so this close button only serves the drawer forms
            // below lg, where the header toggle sits under the
            // drawer and its scrim.
            className="origin-sidebar-item inline-flex h-11 min-h-11 w-11 shrink-0 items-center justify-center lg:hidden"
          >
            <PanelLeftClose aria-hidden="true" size={18} strokeWidth={1.9} />
          </button>
        </div>

        <div className="mt-4 px-3">
          <button
            type="button"
            data-testid="sidebar-new-conversation"
            data-gesture-target="nav:new-conversation" data-gesture-action="navigate"
            onClick={onNewConversation}
            className="origin-sidebar-item flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm"
          >
            <Plus aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'New conversation' : '新しい会話'}
          </button>
        </div>

        <nav aria-label={isEn ? 'Switch screen' : '画面切り替え'} className="mt-2 flex flex-col gap-1 px-3">
          {/* UI/UX P1：11項目を「作業」5件と「見る・探す」4件に
              グループ化し、項目を隠さずに探しやすくする。 */}
          <div aria-hidden="true" className="origin-sidebar-group-label">{isEn ? 'Work' : '作業'}</div>
          {NAV_ITEMS.slice(0, 3).map(renderNavItem)}
          {/* 画像（仕様B）：作業の入口としてコードの次に置く操作行。
              画面ではないため選択状態（aria-current／origin-nav-active）
              は付けない。無効条件は＋メニューの「画像生成」と同一で、
              理由は title で示す（透明度で落とす一律処理はしない）。 */}
          <button
            type="button"
            data-testid="sidebar-image"
            data-gesture-target="nav:image" data-gesture-action="navigate"
            disabled={imageDisabled}
            title={imageDisabledTitle}
            onClick={onOpenImagePanel}
            className="origin-sidebar-item flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm disabled:cursor-not-allowed"
          >
            <ImagePlus aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'Generate an image' : '画像を生成'}
          </button>
          {/* 資料（週次品質検査 第3回 欠陥#7）：画像と同じ操作行。押すと
              チャットへ移り、資料の下書きを入力欄に入れる。下書きが
              入っている間だけ見出しと選択表示を資料に合わせる
              （日次巡回2026-12-27）。 */}
          <button
            type="button"
            data-testid="sidebar-documents"
            data-gesture-target="nav:documents" data-gesture-action="navigate"
            onClick={onOpenDocuments}
            className={`${documentsActive ? 'origin-nav-active' : 'origin-sidebar-item'} flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm`}
          >
            <FileText aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'Make documents' : '資料を作る'}
            {/* 資料作成は画面ではなくモード（デザインP1）。aria-current="page"
                は付けず、状態はヘッダーの解除可能チップで示す。ここでは
                読み上げ用に状態だけ添える。 */}
            {documentsActive && <span className="sr-only">{isEn ? ' (documents mode on)' : '（資料作成モード中）'}</span>}
          </button>
          <div aria-hidden="true" className="origin-sidebar-group-label">{isEn ? 'Look up' : '見る・探す'}</div>
          {/* 成果物（外部検査P0、2026-12-16）：資料を作るの直後に
              置く操作行。押すと成果物の一覧を開き、選んだ成果物を
              ワークスペースで開ける。 */}
          <button
            type="button"
            data-testid="sidebar-artifacts"
            data-gesture-target="nav:artifacts" data-gesture-action="navigate"
            onClick={onOpenArtifacts}
            className="origin-sidebar-item flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm"
          >
            <FolderOpen aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'Artifacts' : '成果物'}
          </button>
          {NAV_ITEMS.slice(3).map(renderNavItem)}
          {/* できること（外部監査⑥、2026-12-07）：機能一覧への入口。
              画像と同じ操作行の扱い（画面ではないため選択状態は
              付けない）。押すとチャットへ遷移し、オリンパネルを
              「できること」タブで開く。 */}
          <button
            type="button"
            data-testid="sidebar-feature-catalog"
            data-gesture-target="nav:feature-catalog" data-gesture-action="navigate"
            onClick={onOpenFeatureCatalog}
            className="origin-sidebar-item flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm"
          >
            <Sparkles aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'What Pixel can do' : 'できること'}
          </button>
        </nav>

        <div className="mt-auto px-3 pb-3 pt-4">
          <button
            type="button"
            data-testid="sidebar-settings"
            data-gesture-target="nav:settings" data-gesture-action="navigate"
            onClick={onOpenSettings}
            className="origin-sidebar-item flex h-11 min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm"
          >
            <Settings aria-hidden="true" size={18} strokeWidth={1.9} />
            {isEn ? 'Settings' : '設定'}
          </button>
        </div>
      </aside>
    </>
  );
}

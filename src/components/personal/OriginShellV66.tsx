import { History, Home, Settings } from 'lucide-react';
import './OriginShellV66.css';

const orinFace = '/brand/origin-shell-v66-orin-face.svg';

export const ORIGIN_SHELL_V66_STORAGE_KEY = 'origin_shell_v66';

/**
 * 第66版シェルの限定公開フラグ。
 * URL が最優先（?shell=v66 で有効、?shell=legacy で即時切り戻し）、
 * 次に端末内設定、既定は旧UI。公開判断までは既定ONにしない。
 */
export function resolveOriginShellV66(search: string, stored: string | null): boolean {
  const shell = new URLSearchParams(search).get('shell');
  if (shell === 'v66') return true;
  if (shell === 'legacy') return false;
  return stored === 'on';
}

export function originShellV66Enabled(): boolean {
  if (typeof window === 'undefined') return false;
  let stored: string | null = null;
  try { stored = window.localStorage.getItem(ORIGIN_SHELL_V66_STORAGE_KEY); } catch { stored = null; }
  return resolveOriginShellV66(window.location.search, stored);
}

type OriginShellV66NavProps = {
  isEn: boolean;
  onHome: () => void;
  onHistory: () => void;
  onSettings?: () => void;
};

/**
 * 背骨（ホーム→回答→履歴→設定）の下部ナビ。回答そのものは既存の
 * 本番チャット経路が担い、ここは既存ハンドラへの導線だけを持つ。
 * 状態表示は全画面不変で「個人情報未送信・0円・学習なし」。
 * 本番チャット自体は通信するため、単に「未送信」とは虚偽表示しない。
 */
export function OriginShellV66Nav({ isEn, onHome, onHistory, onSettings }: OriginShellV66NavProps) {
  return (
    <nav data-testid="origin-shell-v66-nav" aria-label={isEn ? 'Main' : 'メイン'} className="origin-shell-v66-nav">
      <span className="origin-shell-v66-orin" aria-hidden="true">
        <img src={orinFace} alt="" width={36} height={36} />
      </span>
      <button type="button" data-testid="origin-shell-v66-home" onClick={onHome}>
        <Home aria-hidden="true" size={20} strokeWidth={1.9} />
        <span>{isEn ? 'Home' : 'ホーム'}</span>
      </button>
      <button type="button" data-testid="origin-shell-v66-history" onClick={onHistory}>
        <History aria-hidden="true" size={20} strokeWidth={1.9} />
        <span>{isEn ? 'History' : '履歴'}</span>
      </button>
      <button type="button" data-testid="origin-shell-v66-settings" onClick={onSettings} disabled={!onSettings}>
        <Settings aria-hidden="true" size={20} strokeWidth={1.9} />
        <span>{isEn ? 'Settings' : '設定'}</span>
      </button>
      <span data-testid="origin-shell-v66-badge" className="origin-shell-v66-badge">
        {isEn ? 'No personal data sent · Free · No learning' : '個人情報未送信・0円・学習なし'}
      </span>
    </nav>
  );
}

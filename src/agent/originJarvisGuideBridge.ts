// メイン入力欄 → JARVISガイドへの橋渡し（2026-12-22 Preview実測の修正）。
// jarvisUnified=1 のとき、場所案内・押す依頼・スクロール依頼だけを
// チャット送信（サーバー）へ流さず、同一画面内のガイドへ渡す。
// 通常の質問は横取りしない。外部送信・保存なし・費用$0。
export const JARVIS_GUIDE_REQUEST_EVENT = 'origin-jarvis-guide-request';
export const JARVIS_OPEN_SIDEBAR_EVENT = 'origin-jarvis-open-sidebar';
// 設定以外のガイド（履歴・拒否等）では、自動で開いたドロワー式
// サイドバーとスクリムのぼかしを閉じ、対象と案内カードを鮮明にする合図。
export const JARVIS_CLOSE_SIDEBAR_EVENT = 'origin-jarvis-close-sidebar';
// 通常質問の送信時に、大きなJARVISシートとドロワー式サイドバー／
// スクリムのぼかしが回答を覆わないよう、小さくして閉じる合図。
export const JARVIS_MINIMIZE_EVENT = 'origin-jarvis-minimize';

const TARGET_WORDS = ['設定', '履歴', 'サイドバー', 'メニュー', 'トップ', 'ホーム', 'ロゴ', 'マイク', '音声入力', '緊急停止'];

export function isJarvisGuideRequest(raw: unknown): boolean {
  const text = String(raw ?? '').trim();
  if (!text || text.length > 60) return false;
  if (/スクロール/.test(text)) return true;
  if (!TARGET_WORDS.some((w) => text.includes(w))) return false;
  return /どこ|場所|押して|示して|教えて/.test(text);
}

export function dispatchJarvisGuideRequest(request: string): void {
  window.dispatchEvent(new CustomEvent(JARVIS_GUIDE_REQUEST_EVENT, { detail: { request } }));
}

export function dispatchJarvisCloseSidebar(): void {
  window.dispatchEvent(new Event(JARVIS_CLOSE_SIDEBAR_EVENT));
}

export function dispatchJarvisMinimize(): void {
  window.dispatchEvent(new Event(JARVIS_MINIMIZE_EVENT));
}

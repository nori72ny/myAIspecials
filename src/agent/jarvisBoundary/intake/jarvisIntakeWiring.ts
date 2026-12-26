/**
 * JARVIS会話接続の配線契約（2026-12-26）。
 *
 * 既定OFF: ?jarvis=preview&jarvisUnified=1 の限定公開URL配下でのみ有効。
 * 通常トップでは受け取りも表示もしない。
 * 確認カードで本人が画面ボタンを押したときだけ、このイベントで
 * 主入力の下書きへ渡す。自動送信はしない（送信は本人が入力欄から行う）。
 */
export const JARVIS_INTAKE_DRAFT_EVENT = 'origin-jarvis-intake-draft';

export function resolveJarvisIntakeEnabled(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get('jarvis') === 'preview' && params.get('jarvisUnified') === '1';
}

export function jarvisIntakeEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return resolveJarvisIntakeEnabled(window.location.search);
}

/** 確認済み依頼文を下書きへ渡す合図。本文は同一画面内のみで、保存・送信しない。 */
export function dispatchJarvisIntakeDraft(text: string): void {
  window.dispatchEvent(new CustomEvent(JARVIS_INTAKE_DRAFT_EVENT, { detail: { text } }));
}

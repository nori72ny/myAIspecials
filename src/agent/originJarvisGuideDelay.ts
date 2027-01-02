// JARVIS J13検証用ガイド遅延注入（2026-12-25、外部再検査第4回準備）。
//
// 目的: ガイド処理は同期実行のため、実画面で5秒watchdogが発火する条件が
// 現行UIに無く、タイムアウト文言の実画面発火（検証表J13）が未実測だった。
// 専用クエリのときだけ完了申告を遅らせ、watchdog発火・タイムアウト文言・
// 遅れた完了申告の無効化を実画面で測れるようにする。
//
// 安全条件（fail-closed）:
//  - JARVIS限定公開URL（?jarvis=preview&jarvisUnified=1）の配下でのみ有効。
//    クエリなし・通常トップでは一切影響しない（既定無効）。
//  - 遅延は5500〜10000msの整数のみ。それ以外（範囲外・小数・非数値）は
//    無効として0を返す。上限により処理中表示が際限なく続くことはない。
//  - 消費はページ表示中1回限り（呼び出し側で消費後に失効させる）。
//    遅延中も緊急停止・処理停止は即時有効で、停止・タイムアウト後に
//    遅れて来た完了は実行も表示上書きもしない（呼び出し側で世代照合）。
// 外部送信・保存なし。費用$0。

export const JARVIS_GUIDE_DELAY_MIN_MS = 5500;
export const JARVIS_GUIDE_DELAY_MAX_MS = 10000;

/**
 * 検証用遅延（ms）を解決する。有効でなければ0（遅延なし）。
 * watchdog（5000ms）より確実に長く、かつ上限以内の整数だけを受け付ける。
 */
export function resolveJarvisGuideDelayMs(search: string): number {
  const params = new URLSearchParams(search);
  if (params.get('jarvis') !== 'preview' || params.get('jarvisUnified') !== '1') {
    return 0;
  }
  const raw = params.get('jarvisDelayMs');
  if (raw === null || !/^\d+$/.test(raw)) return 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) return 0;
  if (value < JARVIS_GUIDE_DELAY_MIN_MS || value > JARVIS_GUIDE_DELAY_MAX_MS) return 0;
  return value;
}

export function jarvisGuideDelayMs(): number {
  return typeof window !== 'undefined'
    ? resolveJarvisGuideDelayMs(window.location.search)
    : 0;
}

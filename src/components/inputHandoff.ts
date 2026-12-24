/**
 * 入力引き継ぎの共通判定（UI/UX P0、2026-12-24）。
 *
 * 原則：書いた文・下書きは画面遷移で消えない。入口（ホーム／
 * サイドバー／＋メニュー／オリンパネル）から機能画面へ移るとき、
 * 現在の入力は無条件に引き継ぐ。ただし行き先に別の下書きが
 * 既にある場合は、無警告で上書きしない。利用者に確認
 * （置き換える／今の下書きを残す）を求める。
 */

export type InputHandoffDecision =
  | { action: 'keep-current'; value: string }
  | { action: 'fill'; value: string }
  | { action: 'confirm-overwrite'; current: string; incoming: string };

/**
 * 行き先の下書き `current` へ、入口側の入力 `incoming` を
 * 引き継ぐときの判定。
 * - incoming が空：何も運ばない（行き先の下書きを消さない）
 * - current が空：そのまま入れる
 * - 同じ内容：そのまま（確認不要）
 * - 両方あり内容が違う：上書き確認が必須
 */
export function resolveInputHandoff(current: string, incoming: string): InputHandoffDecision {
  const next = incoming.trim().slice(0, 4000);
  if (!next) return { action: 'keep-current', value: current };
  if (!current.trim()) return { action: 'fill', value: next };
  if (current.trim() === next) return { action: 'keep-current', value: current };
  return { action: 'confirm-overwrite', current, incoming: next };
}

/**
 * 添付ファイル名を、引き継ぎ文の末尾へ明示する。添付本体は
 * チャット側に保持されたまま消えないが、行き先画面の入力欄
 * だけでは添付の存在が見えなくなるため、名前を文に残す。
 * 既に同じ行が含まれていれば二重に付けない。
 */
export function withAttachmentNames(text: string, attachmentNames: readonly string[], language: 'ja' | 'en' = 'ja'): string {
  const names = attachmentNames.map((name) => name.trim()).filter(Boolean);
  if (!names.length) return text;
  const line = language === 'en'
    ? `(Attached in chat: ${names.join(', ')})`
    : `（チャットで添付済み：${names.join('、')}）`;
  if (text.includes(line)) return text;
  return text.trim() ? `${text.trimEnd()}\n\n${line}` : line;
}

/**
 * 入口名＝到達先名の正本（UI/UX P0）。入口（サイドバー・
 * ＋メニュー・オリンパネル・機能一覧）と到達先の見出しは
 * 同じ名前を使う。変更時はここを起点に各表示を追随させる。
 */
export const ENTRY_LABELS = {
  agent: { ja: 'まろすけにおまかせ', en: 'Leave it to Marosuke' },
  image: { ja: '画像を生成', en: 'Generate an image' },
  creative: { ja: 'カード・ポスターを作る', en: 'Create cards and posters' },
  coding: { ja: 'コード', en: 'Code' },
  documents: { ja: '資料を作る', en: 'Make documents' },
} as const;

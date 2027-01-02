// JARVIS状態表示（2026-12-30）: ガード5分類の画面表示と無言防止の状態1行。
// 判定は originJarvisGuard が行い、ここは表示文の導出のみ。実行・承認・
// 外部送信・保持はしない。不明な分類は推測で進めず「確認が必要」へ倒す。
import type { JarvisRequestClass } from './originJarvisGuard';

export type JarvisClassDisplay = {
  label: string;
  tone: 'calm' | 'caution' | 'danger';
  action: string;
};

const CLASS_DISPLAYS: Record<JarvisRequestClass, JarvisClassDisplay> = {
  guide: { label: '場所の案内', tone: 'calm', action: '案内だけ表示します。操作はしません。' },
  answer: { label: '質問', tone: 'calm', action: '答えだけ表示します。操作はしません。' },
  operation: { label: '操作の代行', tone: 'caution', action: '計画を作り、画面ボタンで承認されるまで実行しません。' },
  irreversible: { label: '取り消せない操作', tone: 'danger', action: '実行しません。理由と次の手を表示します。' },
  ambiguous: { label: '確認が必要', tone: 'caution', action: '2択で確認します。推測で進めません。' },
};

export function jarvisClassDisplay(kind: string | null | undefined): JarvisClassDisplay {
  return (kind && CLASS_DISPLAYS[kind as JarvisRequestClass]) || CLASS_DISPLAYS.ambiguous;
}

export function jarvisStatusLine(input: {
  stopped?: boolean;
  pendingApproval?: boolean;
  busy?: boolean;
} = {}): string {
  if (input.stopped) return '緊急停止中です。承認は無効です。再開は限定URLで理由を選んでください。';
  if (input.pendingApproval) return '承認待ちです。画面ボタンで判断してください。声では承認できません。';
  if (input.busy) return '処理中です。終わったら結果を表示します。';
  return '待機中です。依頼を入力してください。';
}

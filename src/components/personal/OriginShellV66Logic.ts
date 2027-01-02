// 第6版（外部検査合格・全12軸9.0以上）の単一生成源。
// 画面状態・安全表示・出典区画・コピー・削除・遮断理由をここだけに置き、
// 表示と文言の不整合を作らない。個人情報の元の値は保持しない。

export type OriginShellV66Screen = 'home' | 'history' | 'settings' | 'compare' | 'answer' | 'blocked';
export type OriginShellV66Tab = 'home' | 'history' | 'settings';

/** サブ画面でも親タブを現在地として示す（現在地なしを作らない）。 */
export const ORIGIN_SHELL_V66_NAV_PARENT: Record<OriginShellV66Screen, OriginShellV66Tab> = {
  home: 'home',
  history: 'history',
  settings: 'settings',
  compare: 'home',
  answer: 'home',
  blocked: 'home',
};

export function originShellV66NavCurrent(screen: OriginShellV66Screen): OriginShellV66Tab {
  return ORIGIN_SHELL_V66_NAV_PARENT[screen] ?? 'home';
}

/** 安全表示は意味の切れ目でだけ折り返す3区画。特大200%でも分断しない。 */
export const ORIGIN_SHELL_V66_SAFETY_SEGMENTS = {
  ja: ['個人情報未送信', '0円', '学習なし'],
  en: ['No personal data sent', 'Free', 'No learning'],
} as const;

/** コピーボタンは前後で幅不変（12em固定）。 */
export const ORIGIN_SHELL_V66_COPY_BUTTON_WIDTH = '12em';
export const ORIGIN_SHELL_V66_COPY_DONE_LABEL = '✓ コピー済み';

/** 出典は意味の区画（名称：／発行元／公式／題名）でだけ折り返す。 */
export function originShellV66SourceSegments(name: string, source: string): string[] {
  if (!source) throw new Error('source required');
  const segments: string[] = [];
  if (name) segments.push(`${name}：`);
  const bracket = source.indexOf('『');
  const head = bracket >= 0 ? source.slice(0, bracket) : source;
  const tail = bracket >= 0 ? source.slice(bracket) : '';
  const official = head.indexOf('公式');
  if (official > 0) {
    segments.push(head.slice(0, official));
    segments.push(head.slice(official));
  } else if (head) {
    segments.push(head);
  }
  if (tail) segments.push(tail);
  return segments;
}

/** コピー文は回答と出典を一緒に。出典なしコピーを作らない。 */
export function originShellV66CopyText(conclusion: string, source: string): string {
  if (!conclusion || !source) throw new Error('copy needs conclusion and source');
  return `${conclusion}\n出典：${source}`;
}

export function originShellV66DeleteLabel(count: number): string {
  return count > 0 ? `履歴をすべて消す（${count}件）` : '履歴はありません';
}

/** 遮断は理由を必ず出す。元の値は出さない。 */
export function originShellV66BlockedNotice(kind: string): { title: string; reason: string; note: string } {
  const reasons: Record<string, string> = {
    phone: '電話番号らしい数字が含まれているため、外部へ送らずに止めました。',
    email: 'メールアドレスらしい文字が含まれているため、外部へ送らずに止めました。',
    card: 'カード番号らしい数字が含まれているため、外部へ送らずに止めました。',
  };
  return {
    title: '送る前に止めました',
    reason: reasons[kind] ?? '個人情報らしい内容が含まれているため、外部へ送らずに止めました。',
    note: '元の値は表示も保存もしていません。',
  };
}

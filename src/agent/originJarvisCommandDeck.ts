/**
 * Antigravity Mobile の設計原則のうち、JARVIS に不足していた分だけを取り込む。
 * - 判断待ち（Needs you）を最前面に置く
 * - お知らせは「止まったとき（ブロック）」と「終わったとき（完了）」だけ
 * - 片手で判断できる（承認／やめるは下部の固定行、親指圏）
 * - 読めるチェックリスト（いま何番目かが一目で分かる）
 * - 実行場所を常に明示する
 * 表示の導出だけを行い、実行・承認・通知送信は一切しない。
 * 限定公開・既定OFF・承認は画面ボタンのみ、という既存の安全は変えない。
 */
export type JarvisDeckPrimary = 'needs-you' | 'running' | 'finished' | 'blocked';
export type JarvisCheckState = 'done' | 'current' | 'pending' | 'blocked';

export interface JarvisDeckInput {
  /** 親＋統一を合わせた停止状態。 */
  stopPhase: 'running' | 'requested' | 'unconfirmed' | 'halted';
  awaiting: boolean;
  terminalKind: 'success' | 'cancelled' | 'other' | null;
}

export interface JarvisDeck {
  primary: JarvisDeckPrimary;
  headline: string;
  /** 実行場所の明示。クラウド実行・他アプリ操作を約束しない。 */
  executionPlace: string;
  /** 通知方針の明示。途中経過では知らせない。 */
  notificationPolicy: string;
  /** 片手操作の明示。 */
  oneHandNote: string;
  checklist: { id: string; label: string; state: JarvisCheckState }[];
  /** 読み上げ／通知してよいのはブロックと完了だけ。 */
  announce: boolean;
}

const EXECUTION_PLACE = '実行場所：この端末のブラウザ内（ORIGIN限定公開・読み取り専用）。クラウドや他のアプリは操作しません。';
const NOTIFICATION_POLICY = 'お知らせは「止まったとき」と「終わったとき」だけです。途中経過では鳴らしません。';
const ONE_HAND_NOTE = '判断ボタンは画面下部に固定しています。片手の親指で押せます。声の「はい」は承認になりません。';

export function deriveJarvisCommandDeck(input: JarvisDeckInput): JarvisDeck {
  const base = { executionPlace: EXECUTION_PLACE, notificationPolicy: NOTIFICATION_POLICY, oneHandNote: ONE_HAND_NOTE };
  if (input.stopPhase !== 'running') {
    return {
      ...base,
      primary: 'blocked',
      headline: input.stopPhase === 'requested'
        ? '止まっています：停止の確認が終わるまで待ってください'
        : '止まっています：再開する理由を選ぶまで進みません',
      announce: true,
      checklist: [
        { id: 'plan', label: '計画を確認する', state: 'done' },
        { id: 'decide', label: '画面ボタンで判断する', state: 'blocked' },
        { id: 'result', label: '結果を確認する', state: 'pending' },
      ],
    };
  }
  if (input.awaiting) {
    return {
      ...base,
      primary: 'needs-you',
      headline: '判断待ち：承認するか、やめるかを選んでください',
      announce: false,
      checklist: [
        { id: 'plan', label: '計画を確認する', state: 'done' },
        { id: 'decide', label: '画面ボタンで判断する', state: 'current' },
        { id: 'result', label: '結果を確認する', state: 'pending' },
      ],
    };
  }
  if (input.terminalKind !== null) {
    return {
      ...base,
      primary: 'finished',
      headline: input.terminalKind === 'success' ? '終わりました：結果を確認してください' : '終わりました：何も実行していません',
      announce: true,
      checklist: [
        { id: 'plan', label: '計画を確認する', state: 'done' },
        { id: 'decide', label: '画面ボタンで判断する', state: 'done' },
        { id: 'result', label: '結果を確認する', state: 'current' },
      ],
    };
  }
  return {
    ...base,
    primary: 'running',
    headline: '待機中：計画を作ると、ここに判断待ちが出ます',
    announce: false,
    checklist: [
      { id: 'plan', label: '計画を確認する', state: 'current' },
      { id: 'decide', label: '画面ボタンで判断する', state: 'pending' },
      { id: 'result', label: '結果を確認する', state: 'pending' },
    ],
  };
}

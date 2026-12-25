// JARVIS文言の単一正本（2026-12-24 外部再検査の指摘対応）。
// 拒否・空白・タイムアウト等の文言が証跡間で揺れていたため、
// 結論／理由／次の手の3行構造と用語（「依頼」）をここで固定する。
// 開発語（dry-run等）は利用者向け文言に出さず、括弧の補足へ降格する。

export const JARVIS_GUIDE_EXAMPLES =
  '例：「履歴はどこ？」「設定はどこ？」「下にスクロールして」';

/** 拒否文の固定形: 結論→理由→次の手。 */
export function jarvisRefusalMessage(conclusion: string, nextStep: string): string {
  return `結論：${conclusion}\n`
    + '理由：JARVISは読み取り専用のガイドのみで、ボタンの自動操作や'
    + '外部アプリ・端末全体の操作、送信・削除・購入は実行しません。\n'
    + `次の手：${nextStep}`;
}

export const JARVIS_GUIDE_EMPTY_MESSAGE =
  '結論：依頼が空です。\n'
  + '理由：聞きたい場所や質問が入力されていません。\n'
  + `次の手：場所や質問を入力してください。${JARVIS_GUIDE_EXAMPLES}`;

export function jarvisGuideTooLongMessage(length: number, maxLength: number): string {
  return `結論：依頼が長すぎます（${length}文字）。\n`
    + `理由：この欄では${maxLength}文字以内で受け付けます。\n`
    + '次の手：1つの依頼に絞って短く言い換えてください。'
    + `${JARVIS_GUIDE_EXAMPLES}長い質問は画面下のメイン入力欄から送ってください。`;
}

export const JARVIS_GUIDE_TIMEOUT_MESSAGE =
  '結論：確認に時間がかかっています。操作は実行されていません。\n'
  + '理由：決められた時間内に確認が終わりませんでした。\n'
  + '次の手：「案内を消す」で閉じて、もう一度短く聞いてください。';

export const JARVIS_EXECUTE_RECORDED_MESSAGE =
  '実行を記録しました。実際の操作・外部送信はしていません。';

/** 枠表示の完了文。対象名の「〜を示す（押しません）」形を自然文へ直す。 */
export function jarvisGuideShownMessage(label: string): string {
  const place = label
    .replace(/（押しません）$/, '')
    .replace(/を示す$/, '')
    .trim();
  const subject = place ? `${place}を` : '';
  return `${subject}枠で示しました。押していません。ご自身で押してください。`;
}

export const JARVIS_CLOSED_CANCEL_MESSAGE =
  '閉じたため承認を取り消しました。操作は実行されていません。';

export const JARVIS_REQUEST_CHANGED_CANCEL_MESSAGE =
  '依頼が変わったため承認を取り消しました。操作は実行されていません。';

export const JARVIS_VOICE_NOT_READY_MESSAGE =
  '声の指示はまだ使えません（本人確認の仕組みが未接続のため）。'
  + '緊急停止だけは誰の声でも使えます。';

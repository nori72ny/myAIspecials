/**
 * 「オリンにおまかせ」（旧称エージェント）の表示名と説明文の正本。
 *
 * 名前はオーナー判断待ちの候補（2026-12-16 ガイド
 * AGENT_GUIDE_AND_NAME_2026-12-16.md の推奨案）。採用・変更時は
 * このファイルだけを差し替えれば、サイドバー・画面見出し・
 * ワークスペース見出し・説明文が追随する。
 */
export const AGENT_GUIDE_COPY = {
  /** サイドバーの表示名（候補）。 */
  sidebarLabel: { ja: 'まろすけにおまかせ', en: 'Leave it to Marosuke' },
  /** 画面見出し（候補）。 */
  heading: { ja: 'まろすけにおまかせ', en: 'Leave it to Marosuke' },
  /** 見出し直下に常時表示する短文。承認前に作業を始めないことを含む。 */
  intro: {
    ja: '任せたいことを書くと、まず計画を作ります。確認して承認すると、調べる・まとめる・文書にする作業を進めて結果をお渡しします。承認するまで作業は始めません。',
    en: 'Describe what you want done and a plan is made first. Review and approve it, and the work — researching, summarizing, drafting — proceeds and the result is handed back. Nothing starts before you approve.',
  },
  /** 「使い方」詳細（折りたたみ内）。 */
  usageTitle: { ja: '使い方', en: 'How to use' },
  usageSteps: {
    ja: [
      '1. 任せたいことを書く（資料は添付できます）',
      '2. 計画を確認する（手順が合わなければ作り直せます）',
      '3. 承認すると実行し、進み具合と結果を表示します',
    ],
    en: [
      '1. Write what you want done (you can attach materials)',
      '2. Review the plan (it can be remade if the steps do not fit)',
      '3. Approve to run it; progress and the result are shown',
    ],
  },
  usageNotes: {
    ja: [
      '無料枠の上限で止まった作業は「これまでの作業」から再開できます',
      'パスワードや個人情報は書かないでください',
    ],
    en: [
      'Work stopped at the free-tier limit can be resumed from past work',
      'Do not write passwords or personal information',
    ],
  },
  /** 例チップ。タップで入力欄へ入るだけ（即送信しない）。 */
  exampleChips: {
    ja: [
      'テーマを調べて要点をまとめ、文書案を作って',
      '添付資料を読み解いて、比較表を作って',
      'コードを作って、テストまで確認して',
    ],
    en: [
      'Research a topic, summarize the key points, and draft a document',
      'Read the attached materials and make a comparison table',
      'Write code and check it with tests',
    ],
  },
} as const;

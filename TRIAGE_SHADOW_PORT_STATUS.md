# 振り分け第1段（shadow）移植ステータス（2026-12-31）

昨夜の隔離実装（`origin-synthesis-triage-shadow-20261230`、詳細は同フォルダの
`TRIAGE_SHADOW_STATUS.md`）を、App.tsxのある現行main相当へ移植した記録。
記録のみ・挙動不変。push・公開・外部検査は未実施。合格ではない。

## 土台と移植

- 土台：`origin-cf-evidence-20261230`（PR #1975マージ済み内容、App.tsxあり、PR-A/B入り）を
  `origin-synthesis-triage-shadow-port-20261231` へ新規コピー（node_modules除外、
  実行時は `origin-uiux-reinspect5-20261230/node_modules` へシンボリックリンク。
  土台側node_modulesはvitestのチャンク欠落で使用不可だった）。
- 移植した変更（6ファイル）：
  - 修正2：`src/legacy/originChatRouter.ts`、`src/legacy/originResearchRouter.ts`
    （合成ディスパッチ直前のshadow評価＋ログ＋下流3か所ずつのrouting記録）
  - 新規3：`src/research/groundedResearchSynthesisTriageShadow.ts`、
    `src/research/groundedResearchSynthesisTriageShadow.test.ts`（単体16件）、
    `src/legacy/originResearchRouterSynthesisTriageShadow.test.ts`（統合3件）
  - 文書1：本書（昨夜のステータス文書は昨夜ツリー側に残置）
- 重なり確認：両ルーターとも、土台と昨夜ツリーの差分は振り分け記録の追加のみ
  （research側は最終routing行の書き換え1行を含む）。他レーンのマージ済み変更の
  巻き戻しなし。UI系ファイルには触れていない。

## 検証（実数、証拠段階 TEST-COVERED／EXECUTED）

- 対象スイート6ファイル：**52/52合格**（新規19件含む）。
- `tsc --noEmit`：exit 0。
- 全体テスト（単一コマンド、`tests/e2e/**`・`tests/api/**` 除外、自前ログ
  `~/workspace/triage-port-fullsuite.log`）：788ファイル・10,917件中
  **10,916合格・1失敗**。失敗は `src/App.voiceConversation.test.tsx` の
  タイムアウト（5秒）で本変更と無関係。同ファイル単独再実行は **6/6合格**。

## 残件・判断事項

- push・Draft PR・CI：オーナー承認待ち。マージ・公開はその後の判断。
- enforce（wouldTriage時のテンプレート直答配送）：shadowのヒット率実測後に統括裁定。
- ヒット率の分母は合成ディスパッチ到達回。`wouldTriage × synthesisStatus` の交差で数える。
- 点数は上げていない（ORIGIN全体45/100据え置き、外部合格0件、本スライス未公開・未測定）。

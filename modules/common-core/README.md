# common-core（S1契約＋S2能力台帳＋S3強化）

状態: 未配線・既定OFF・既存挙動不変。**合格ではない**（外部合格0件）。

- `s1-core-contract/` — 機械可読契約＋検証器・ルーティング判定
- `s2-capability-ledger/` — 能力台帳（ORIGIN=マスク形 / SOLA=実データ形）
- `s3-core-hardening/` — 操作正規化・承認署名・単回消費・台帳連鎖
- `DATA_SEPARATION.md` — コード同一・データ分離の正本
- `WIRING_REQUIREMENTS.md` — 配線受入要件（配線自体は別承認）
- テスト: `node scripts/run-common-core-tests.mjs`（359件、期待ファイル32件必須。対応Nodeは20.x／22.x／24.x（359形のNode 20／22実測は未実施。351形は検査者がNode 20で再現したが359形の実測ではない。ローカル実測はNode v24.22.1のみ。WIRING §34〜§38）。件数由来: 凍結167＋ChatGPT v9 12＋Claude v9 8＋Perplexity v9・L-1〜L-3 12＋Claude v10 14＋Claude v11パッチ 4＋v11回帰 7＝224、＋Perplexity v12 4＝228、＋Perplexity v13 6＝234、＋Perplexity v14 7＝241、＋Perplexity v15 8＝249、＋Perplexity v16 8＝257、＋Perplexity v17 8＝265、＋Perplexity v18 8＝273、＋Perplexity v19 8＝281、＋Perplexity v20 10＝291、＋Perplexity v21 10＝301、＋holdout 2027-01-01 8＝309、＋Perplexity v23 10＝319、＋Perplexity v24 8＝327、＋Perplexity v25 8＝335、＋Perplexity v26 8＝343、＋Perplexity v27 8＝351、＋Perplexity v28 8＝359件。詳細表はランナー冒頭。CIでの実行は演繹的証拠の範囲のみでCI一次証拠は未取得、現headはfailure 3で原因未確定）
- 件数の条件（D-11、Claude v10）: 上記は同梱台帳・実行日時点のローカル実走値であり、形と日付で変わる。マスク形と実データ形では台帳依存テストの前提が異なり（実データ形の全台帳JSONは公開側に同梱されない）、台帳の鮮度境界（最古レコードの30日窓）を過ぎると台帳検証は stale（exit 2）になる。過去の「209/209」等の数値を条件なしに引用しないこと。CI・Preview・実配線・外部再検査の合格を意味しない。

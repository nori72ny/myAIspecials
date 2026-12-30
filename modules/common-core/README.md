# common-core（S1契約＋S2能力台帳＋S3強化）

状態: 未配線・既定OFF・既存挙動不変。**合格ではない**（外部合格0件）。

- `s1-core-contract/` — 機械可読契約＋検証器・ルーティング判定
- `s2-capability-ledger/` — 能力台帳（ORIGIN=マスク形 / SOLA=実データ形）
- `s3-core-hardening/` — 操作正規化・承認署名・単回消費・台帳連鎖
- `DATA_SEPARATION.md` — コード同一・データ分離の正本
- `WIRING_REQUIREMENTS.md` — 配線受入要件（配線自体は別承認）
- テスト: `node scripts/run-common-core-tests.mjs`（167件、期待ファイル9件必須）

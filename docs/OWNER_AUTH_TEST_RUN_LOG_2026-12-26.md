# 本物認証 対象テスト連続・並列実行ログ（2026-12-26）

対象: Draft PR #1922 head `d330d222132d219284b3cf93c27951d02e9fdbce` 相当の作業コピー
（証拠文書 blob `ec5b155257de0b4eddc0a156cef7eb96d3cf082b` が head と一致を確認）。
合格とは言わない。費用$0。

- 実行コマンド: `npx vitest run src/server/ownerSessionRouter.test.ts`
- Node: v24.22.1
- 連続20回: 20/20 exit 0、各回 Test Files 1 passed (1)
- 並列4プロセス: 4/4 exit 0、各回 Test Files 1 passed (1)
- 件数確認の単独実行（NO_COLOR=1、同コマンド）: Test Files 1 passed (1) /
  Tests 14 passed (14)、exit 0、Duration 33.92s
- 失敗・スキップ・タイムアウト: なし（全24回 exit 0）
- 時計モック: `pinClockToWindowMiddle()` は各テストの finally 相当で
  restore する実装（`ownerSessionRouter.test.ts`）。判定 `[401x5, 429]`
  全列固定は不変更。

## 生ログ（ANSI除去のみ、数値は原文どおり）

```text
node v24.22.1 start 2026-12-26T04:37:36+00:00
command: npx vitest run src/server/ownerSessionRouter.test.ts
seq 1 exit=0 duration=39s  Test Files  1 passed (1)
seq 2 exit=0 duration=20s  Test Files  1 passed (1)
seq 3 exit=0 duration=17s  Test Files  1 passed (1)
seq 4 exit=0 duration=17s  Test Files  1 passed (1)
seq 5 exit=0 duration=16s  Test Files  1 passed (1)
seq 6 exit=0 duration=19s  Test Files  1 passed (1)
seq 7 exit=0 duration=32s  Test Files  1 passed (1)
seq 8 exit=0 duration=42s  Test Files  1 passed (1)
seq 9 exit=0 duration=43s  Test Files  1 passed (1)
seq 10 exit=0 duration=33s  Test Files  1 passed (1)
seq 11 exit=0 duration=25s  Test Files  1 passed (1)
seq 12 exit=0 duration=17s  Test Files  1 passed (1)
seq 13 exit=0 duration=17s  Test Files  1 passed (1)
seq 14 exit=0 duration=19s  Test Files  1 passed (1)
seq 15 exit=0 duration=17s  Test Files  1 passed (1)
seq 16 exit=0 duration=19s  Test Files  1 passed (1)
seq 17 exit=0 duration=17s  Test Files  1 passed (1)
seq 18 exit=0 duration=24s  Test Files  1 passed (1)
seq 19 exit=0 duration=25s  Test Files  1 passed (1)
seq 20 exit=0 duration=29s  Test Files  1 passed (1)
par 1 exit=0 duration=84s  Test Files  1 passed (1)
par 2 exit=0 duration=85s  Test Files  1 passed (1)
par 3 exit=0 duration=86s  Test Files  1 passed (1)
par 4 exit=0 duration=85s  Test Files  1 passed (1)
end 2026-12-26T04:47:09+00:00
```

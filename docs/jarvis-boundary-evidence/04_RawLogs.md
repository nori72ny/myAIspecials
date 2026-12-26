# 04_RawLogs（SHA-256 整合性記録）

- **文書ID**: `JARVIS-EVIDENCE-04`
- **作成日**: 2026-12-25
- **ハッシュアルゴリズム**: `SHA-256`（`sha256sum`）

## 1. 記録ルール

1. すべての成果物ソースコード、テストログ、型チェックログ、パケットキャプチャ、マニフェスト出力は **改変せず** に保存し、`SHA-256` を本表へ追記する。
2. 生ログに個人情報・APIキー・セッションCookie・認証トークンを含めないこと。
3. 外部検査者（Gemini / ChatGPT / Claude）が同一ファイルに対して再現検証できるよう、実行コマンドとランタイムバージョンを明記する。

## 2. 成果物・生ログ SHA-256 チェックサム一覧

| ファイルパス | 種別 | SHA-256 | 実行日時 (UTC) | 備考 |
|---|---|---|---|---|
| `src/ipc_boundary.ts` | ソースコード | `80f8df4437d8878ef09c15e9e6b60aff3b4f521f4ee69837441e486fee083072` | `2026-12-25T14:17:57Z` | IPC境界・Denylist・状態機械（PLAY_BILLING優先順位修正後） |
| `src/pii_scrubber.ts` | ソースコード | `27c6c68e77064836f9bdc078a9684eddadfaa8f8c29d64a5aae7e69abbf32bd8` | `2026-12-25T14:17:57Z` | 純関数PIIスクラバ・送信ゲート |
| `tests/jarvis_boundary.test.ts` | テストコード | `e16f08b51275fcfab92bc7499750fbf5529b8c205d1b0401ec3a25de757e7e7e` | `2026-12-25T14:17:57Z` | 敵対的40ケース |
| `evidence/compliance_ledger.csv` | 台帳 | `87e51e8d3bf3a0f4bce65cd6a322a0375132fd38db80cb521312554dcabde0c2` | `2026-12-25T14:17:57Z` | 適合台帳雛形 |
| `logs/typecheck.log` | 生ログ | **未取得（未検証）** | — | オフライン環境で `npm install typescript` が `EAI_AGAIN` のため `tsc --noEmit` 未実行 |
| `logs/test_run.log` | 生ログ | **未取得（未検証）** | — | オフライン環境で公式 `vitest` 未導入 |
| `logs/test_run_node_shim.log` | 生ログ | `b05c22d5f244cf9bf14473ae22ff0fef0915744d392c5999f074233fe4721093` | `2026-12-25T14:17:57Z` | Node v22.23.5 `--experimental-strip-types` + 互換シムで **40/40 PASS**（型チェックは非実施） |
| `logs/android_dumpsys_package.txt` | 実機証跡 | **未取得** | — | 注入アプリ権限（Step 2） |
| `logs/network_capture.pcap.sha256` | 実機証跡 | **未取得** | — | パケットキャプチャ（Step 2） |

## 3. 再現コマンド（テンプレート）

```bash
node -v
npm -v
npx tsc --noEmit
npx vitest run --reporter=verbose
sha256sum src/*.ts tests/*.ts evidence/compliance_ledger.csv logs/*.log
```

## 4. 改ざん検知メモ

- 外部提出時に本ファイルと各対象ファイルの `sha256sum -c` 結果を添付すること。
- 署名付きGitタグ（`git tag -s`）での固定を推奨。

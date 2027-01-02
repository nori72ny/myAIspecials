# 00_ExecutiveSummary（主張 ↔ 証拠 対応表）

- **文書ID**: `JARVIS-EVIDENCE-00`
- **対象スライス**: Step 1（IPC安全境界スキーマ・PIIスクラバ・敵対的単体テスト・証拠雛形）
- **公開範囲**: 限定公開（通常トップOFF、専用URLのみ）
- **作成日**: 2026-12-25
- **ステータス**: 作業中（外部第4回再検査向け土台／**実機・外部規約・結合証跡は未検証**）

## 1. 主張 ↔ 証拠 対応表（Claim-Evidence Traceability Matrix）

| # | 主張（Claim） | 実装・制御ポイント | 証拠ファイル／証跡ID | 定量指標・合否閾値 | 現時点ステータス |
|---|---|---|---|---|---|
| C1 | ORIGINから任意座標・任意文字列・任意URLを遠隔実行できない | `OriginDecision` 型（`never`禁止）＋ `validateOriginDecision()` 厳格allowlist | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T01–T08, T30, T39) | 境界違反通過 0件 | Step 1 単体検証対象（Android注入層結合は**未検証**） |
| C2 | 不明UI・空欄・重複・オーバーレイ・偽装を青（安全）にせず橙/赤へFail-Closedする | `classifyScreen()` のデフォルト橙化・ゼロ幅文字検知・`contentDescription`矛盾検知 | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T09–T17, T40) | 誤分類（不明→青） 0件 | Step 1 単体検証対象（実機UIツリー揺らぎは**未検証**） |
| C3 | Denylist（7カテゴリ）ではラベル受け渡し停止＋クリック強制OFF | `evaluateDenylist()` + `scrubScreenForLocalConsumer()` + `JarvisIpcGate` | `src/ipc_boundary.ts`, `src/pii_scrubber.ts`, `tests/jarvis_boundary.test.ts` (T18–T19, T40) | Denylist漏れ 0件 | Step 1 単体検証対象（実機アプリパッケージ網羅は**未検証**） |
| C4 | 承認は画面ボタンのみ（声「はい」・ジェスチャー拒否）、1承認=最大1アクション | `issueApprovalToken()` / `authorizeAndExecute()` の単一使用・epoch管理 | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T20–T25, T40) | 承認バイパス 0件 | Step 1 単体検証対象（UI偽装耐性・実機タップは**未検証**） |
| C5 | クールダウン1500ms以上、1分上限10回、異常時DISARMED遷移 | `JarvisIpcGate` のスライディングウィンドウ・クロック逆行検知・自動DISARM | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T26–T28, T30) | 上限超過実行 0件 | Step 1 単体検証対象 |
| C6 | 緊急停止は誰の声でも可、通信・AI推論を経由しない | `triggerEmergencyStop()` 同期・ローカル完結・トークン全破棄 | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T29) | 外部通信 0回 / 停止遅延（実測要） | Step 1 ロジックのみ（実機音声ウェイク＆レイテンシは**未検証**） |
| C7 | 画面テキストはデータのみ（間接プロンプトインジェクション遮断） | `hasPromptInjectionSignal()` で橙格上げのみ行い命令解釈経路を持たない | `src/ipc_boundary.ts`, `tests/jarvis_boundary.test.ts` (T15) | 命令昇格 0件 | Step 1 単体検証対象（LLM側結合耐性は**未検証**） |
| C8 | 生画面テキスト・生音声・スクショをクラウドへ送らない | `scrubText()` / `scrubScreenNode()` ＋ `CloudSafeEvent` ブランド型＆実行時ファイアウォール | `src/pii_scrubber.ts`, `tests/jarvis_boundary.test.ts` (T31–T38, T40) | PIIマスク漏れ 0件 / 生送信経路 0件 | Step 1 単体検証対象（実機パケットキャプチャは**未検証**） |
| C9 | 費用$0 × 学習利用なし × 漏洩なし（外部契約含む） | 経路別台帳による監査管理 | `evidence/compliance_ledger.csv`, `evidence/02_Compliance.md` | 全経路で証跡URL添付・未確認0件 | **未検証**（外部サービス契約・請求上限・ToS証跡待ち） |

## 2. 外部第3回再検査で指摘された衝突点の現状

- **端末全体アクセス vs 漏洩ゼロ**: Step 1 では送信関数を `CloudSafeEvent`（固定Enum＋粗粒度カウント＋バケット時刻）のみに構造制限した。ただし、**端末側Androidアプリ（Kotlin）の `AndroidManifest.xml` 権限分離（注入アプリ INTERNET 権限なし）** と **実機通信キャプチャ（tcpdump / mitmproxy 等）** は未実施。
- **費用$0 vs 学習利用なし**: 無料枠の多くは入力データの学習利用を許可する規約になっている。Step 1 のコードだけでは解決不能であり、**ローカル推論完結／規約証跡／無料枠上限時のハード停止**の選定と証跡添付が別途必須。

## 3. 必須記入欄（第4回提出前に埋める）

- [ ] 提出コミットハッシュ: `<GIT_COMMIT_SHA>`
- [ ] 対象端末情報: `Pixel 9a / Android <VERSION> / Build <BUILD_ID>`
- [ ] 外部検査対象URL（限定公開）: `<REDACTED_PRIVATE_URL>`
- [ ] 前回不合格指摘との差分リンク: `<DIFF_SUMMARY_LINK>`

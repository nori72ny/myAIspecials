# 01_Architecture_TrustBoundary

- **文書ID**: `JARVIS-EVIDENCE-01`
- **作成日**: 2026-12-25
- **ステータス**: 設計・Step 1境界契約定義済み（Android実体・結合は**未検証**）

## 1. Trust Boundary 図

```mermaid
flowchart LR
    subgraph Device["Pixel 9a (Trusted Local Boundary / Offline-First)"]
        UI["対象アプリ画面 (Untrusted Data Source)"]
        INJ["注入アプリ (NO INTERNET permission)"]
        BR["橋渡しアプリ (IPC Boundary Gate + PII Scrubber)"]
        ESTOP["ローカル緊急停止 (No Network / No AI)"]
        BTN["物理/画面承認ボタン (UI_BUTTON Only)"]
    end

    subgraph Cloud["ORIGIN Personal (Restricted Cloud / Unprivileged Advisor)"]
        OR["ORIGIN推論層 (Enum Candidate Proposer Only)"]
    end

    UI -->|"未信頼UIノード"| INJ
    INJ -->|"ローカルIPC (Binder/AIDL)\nDenylist時は空配列+クリックOFF"| BR
    ESTOP -->|"同期 DISARM + epoch++"| BR
    BTN -->|"単一使用承認トークン"| BR
    BR -->|"CloudSafeEventのみ\n(固定Enum/意図ID/粗粒度件数/バケット時刻)"| OR
    OR -->|"OriginDecisionのみ\n(固定Enum/スロットID/nonce/TTL)"| BR
    BR -->|"検証済み1アクション\n(クールダウン>=1500ms, <=10/min)"| INJ
```

## 2. コンポーネント別 権限・責務分離

| コンポーネント | 許可する権限 | 明確に禁止する権限・データ | 境界検証モジュール |
|---|---|---|---|
| **注入アプリ (Pixel 9a)** | AccessibilityService（最小対象）、ローカルBinder IPC | `android.permission.INTERNET` 完全禁止、外部HTTP/WS禁止、独自判断でのクリック禁止 | Android Manifest 検査（**未検証**） |
| **橋渡しアプリ (Bridge)** | ローカル音声緊急停止受付、画面承認ボタン表示、IPC検証、PIIスクラブ、`CloudSafeEvent`送信 | 生画面テキスト・生音声・スクショ送信、声/ジェスチャーによる承認発行、Denylist画面のラベル転送 | `src/ipc_boundary.ts`, `src/pii_scrubber.ts` |
| **ORIGIN Personal** | 固定Enum候補 `OriginDecision` の返却 | 任意座標・任意文字列・任意URL返却、リスク格下げ（AMBER→BLUE）、直接の端末操作 | `validateOriginDecision()` |

## 3. Fail-Closed 遷移条件

以下のいずれかが発生した場合、橋渡しアプリは即座に `DISARMED` へ遷移し、発行済み承認トークンを全無効化する。

1. `validateOriginDecision()` での型/キー/Enum/プロトタイプ汚染/TTL違反
2. Denylist画面またはパッケージ名欠損/`FLAG_SECURE`画面へのクリック試行
3. 承認なし実行、声/ジェスチャー承認試行、トークン使い回し・不一致
4. `expectedRiskTier` によるリスク格下げ試行
5. 1分10回の上限超過
6. 時刻の逆行・NaN・非整数値
7. 内部例外（`catch` 節で必ず `DISARMED`）
8. 緊急停止トリガー（誰の声でも可・通信/AI非経由）

## 4. 必須記入欄（実機統合時に埋める）

- [ ] 注入アプリ `AndroidManifest.xml` の `dumpsys package` 権限一覧（`INTERNET` 非保持の証跡）
- [ ] Binder/IPC の署名検証（`signature` レベル `protectionLevel`）とUID分離証跡
- [ ] 通常トップOFF・専用URL限定のルーティング設定証跡
- [ ] クールダウン・1分上限・DISARMED永続化の再起動耐性確認

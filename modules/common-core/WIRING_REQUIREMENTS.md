# 配線受入要件（D6、Perplexity v7、2026-12-30）

状態: 未配線・既定OFF。本書は配線（wiring）時の必須要件と受入テストを
明文化するもので、配線そのものではない。配線・有効化は別途オーナー承認。
費用$0・個人情報非漏洩・学習利用なしを維持する。**合格ではない。**

各項目は「要件／既存機構（隔離コード内）／受入テスト（配線後に実測）」。
受入テストが1つでも落ちる、または無言で成功する場合は配線を有効化しない。

## 1. 外部ピン（台帳・消費ログの外部固定）

- 要件: `expectedDigest` / `expectedRecordIds`（台帳）と
  `expectedHeadHash`（消費ログ）は、データ隣接ファイルではなく
  レビュー済みコミット／署名マニフェスト等の外部アンカーから注入する。
  ピン不在で判定を許可しない（fail closed）。
- 既存機構: `validateLedger(opts.expectedDigest/expectedRecordIds)`、
  `consumeApprovalId(opts.expectedHeadHash)`、`ledgerDigest`。
  `DATA_SEPARATION.md` 運用規則4。
- 受入テスト: ピン不一致・ピン不在・台帳の整合的書き換え（数値改変＋
  digest再計算）・消費ログ全削除・レコード削除の各攻撃が拒否され、
  UIに理由が表示されること。

## 2. 鍵 custody（署名鍵保管）

- 要件: Ed25519秘密鍵は実行プロセスから読めない custody に分離し、
  判定側へは公開鍵のみ注入する。鍵の生成・保管・ローテーション手順を
  文書化し、秘密鍵をリポジトリ・ログ・チャットへ置かない。
- 既存機構: `approval-signature.mjs`（鍵種Ed25519必須、非Ed25519拒否）。
  鍵保管自体は本モジュールでは解決しない（冒頭コメントどおり）。
- 受入テスト: 不正鍵・RSA鍵・失効鍵・公開鍵差し替えで署名検証が
  拒否されること。秘密鍵がプロセス環境・ファイルから読めないこと。

## 3. 承認者認証と失効

- 要件: STRICT承認の発行側で承認者認証を必須化し、失効リスト
  （revocation）を判定時に照合する。承認カードは1枚1操作・TTL上限・
  payloadDigest＋targetHash束縛を維持する。
- 既存機構: `validateApproval` / `checkTrustedApproval`（束縛・TTL・
  単回消費）、`consume.mjs`（消費ログ・リプレイ拒否）。
- 受入テスト: 未認証発行・失効済みカード・期限切れ・リプレイ・
  別操作への流用がすべて拒否されること。

## 4. 同意フラグ・dataClassの出所

- 要件: `itemConsent` / `modelSendConsent` / `zdrRoute` / `dataClass` /
  `containsSecretValue` / `sanitized` はpayload自己申告に依存せず、
  UI／入力境界で確定した値を信頼側（opts/descriptor）から注入する。
  分類は下げる方向に上書きできない（effectiveClassの単調性維持）。
- 既存機構: executor記述（`describeOperation`）による操作種別・
  targetHashの信頼側束縛、ステップ単位の同意要求（親から借用不可）。
- 受入テスト: payload側で同意・分類を偽装した入力が、信頼側値との
  不一致として拒否されること。L2/L3がremote-effect操作へ乗らないこと。

## 5. 判定→消費→実行の一経路化

- 要件: 実行許可は `decideRequestAndConsume` 一経路のみ。純判定
  （`decideRouting` / `decideOps` 単体）の結果を実行許可に使わない。
  S1単体経路でも外部効果はpayloadHash束縛済みであること
  （D3修正、Perplexity v7）。
- 既存機構: `normalize-decide.mjs` の前提束縛・合同入口決定、
  `consume.mjs` の単回消費。承認付き実行は署名レコード
  （`consumeOpts.signedApprovals`）＋`publicKey`必須で、結果は
  常に`consumedHeadHash`を返す（D4修正、Claude v7、統合済み）。
  手組み`verifiedApprovals` mapだけでは実行allowにならない。
- 受入テスト: 純判定のみで実行が始まらないこと。消費と実行の間で
  payloadを差し替えた場合に拒否されること。

## 6. 無言失敗の禁止

- 要件: 消費失敗・ロック喪失・head不一致・ピン不一致・同意欠落・
  判定denyは、理由コード付きでUIへ表示し、成功として流さない。
  書きかけ消費ログの復旧はピン照合付き手動手順のみ（自動修復なし）。
- 既存機構: 理由コード／規則ID（`REASON_RULE`）、S1 READMEの復旧手順。
- 受入テスト: 上記各失敗を注入し、UI表示とログに理由が残り、
  操作が実行されないこと。

## 7. マスク／実データ分離の維持

- 要件: ORIGIN（public）はマスク形、SOLA（private）は実データ形。
  マスク生成は未知レコードで停止し、`expiresAt` 除去時は
  `expiresAtRedacted: true` を付与する（D4修正、Perplexity v7）。
  既存公開分（履歴・PR差分）の回収ではないことを明示し続ける。
- 既存機構: `DATA_SEPARATION.md`、`freshnessReport` の
  `fresh: null`（unknown）表示、台帳ピン。
- 受入テスト: マスク形に限定URL・本番参照・期限実値が含まれないこと
  （走査0件）。期限除去レコードが fresh と表示されないこと。

## 未実施（配線承認とは別に必要）

- 上記受入テストの実配線での実測、実機確認、外部再検査。
- SOLA Cloudflareビルド／Preview確認、CI全緑（CodeQL含む）の実確認。
- 台帳数値の出典原典・期限の実データ側検証（A2）、PR差分・Previewの
  一次証拠（A5）。これらが揃うまで合格とは言わない。

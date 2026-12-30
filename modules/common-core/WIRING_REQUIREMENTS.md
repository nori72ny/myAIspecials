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

## 8. Claude v8 追加要件（2026-12-31、隔離修正と対）

- 実行入口（`decideRequestAndConsume`）は信頼側記述子
  （`describeOperation`）・消費ストア・ヘッドピン
  （`expectedHeadHash`）の3点が揃わない限り許可しない（M2/H1）。
  ピンは外部アンカーから注入し、結果の `consumedHeadHash` を
  次回ピンとして外部へ固定する。ピン不在・不一致は理由コード付き拒否。
- 送信は中身と宛先を束縛する（H2）：peer/external/model 送信は
  payload digest（S1側 `payloadHash`）必須、external は `endpoint`
  必須で、ゲート操作とルーティング単位で一致すること。L2同意は
  同意記録自体に同じ digest を持たせて照合する配線が別途必要
  （現行はフラグのみで、同意と中身の暗号的束縛は未実装）。
- 主導の決定（M1）：能力上書き（R5）は連携可能（L0/L1）な場合のみ。
  個人区分（L2/L3）を含む複合依頼の調整役は発生元システムに固定する
  ため、配線は信頼側 opts で `originSystem`（`ORIGIN`/`SOLA`）を
  必ず渡すこと。渡さない場合の調整役は最終成果物種別で決まるため、
  個人区分では配線不備として扱い有効化しない。
- マスク走査（C2）：除去語彙による公開ツリー全体の走査は private 側の
  マスク生成手順でのみ行い、語彙そのものを public 側のコード・
  テスト・文書へ書かない（連結・ハッシュ化も不可）。公開側テストは
  構造検査（期限値なし・URLなし）のみを持つ。既公開分の回収ではない
  ことは DATA_SEPARATION.md の限界どおり。
- 台帳CLI（M3）はピンの digest を必ず照合する。ピンがデータ隣接で
  ある限界は変わらないため、外部固定（項目1）を別途行う。


## 9. ビルドとテストの分離（D-01、Perplexity v8）

- 要件: 本番ビルド（`npm run build`）に common-core テストを挿入しない。
  SOLA はマージ＝本番公開であり、ビルド失敗とテスト失敗を混同すると
  切り分けと切り戻しを誤る。テストは `test:common-core` /
  `verify:prepush` と CI の独立ステップで実行し、故意失敗が CI を
  赤くすることを配線時に実測する。
- 既存機構: `scripts/run-common-core-tests.mjs`（期待ファイル9件を
  名指し必須、欠落は FAIL）。SOLA `package.json` の build から
  ランナーを除去済み（隔離修正、push前）。
- 受入テスト: テストを故意に落として CI が失敗し、本番ビルド単体は
  テスト結果に依存しないこと。Preview 失敗時はビルドログで
  generateIcons / securityAudit / tsc / vite のどこか特定できること。

## 10. 宛先省略の導出（D-09、Perplexity v8）

- 要件: 宛先省略は種別の固定宛先へ導出する（S1 実効宛先＝S3
  normalizeOp）。明示された不正宛先・未知種別は UNKNOWN で deny。
  承認 digest は正規化形（導出後）で計算し、旧 UNKNOWN 宛先 digest
  で署名されたカードは無効（fail closed、再発行が必要）。
- 受入テスト: 省略形と宣言形で判定・digest が一致すること
  （総当たり主スイープ不一致 489→0）。

## 11. 不可逆な非STRICT操作と承認形状（D-03/D-08、Perplexity v8）

- 要件: peer-share / local-read / local-write の不可逆操作は両ゲート
  deny（`IRREVERSIBLE_NON_STRICT_DENIED`）。不可逆作業は STRICT 種別
  ＋束縛承認で記述する。承認レコードは S3 でも S1
  `validateApproval` で形状再検査する（operationCount・payloadType・
  nonce・未知フィールド・approvalId 一致）。手組み
  `verifiedApprovals` は完全形状でなければ deny。
  `verifiedApprovalsFromRecords` は署名済み payload 全形を渡す。
- 受入テスト: 形状変異6種×STRICT16種×L0/L1 の不一致 192→0。

## 12. R5 期限とマスク標識（D-02/D-04、Perplexity v8）

- 要件: R5 主導交代は両スナップショットに明示 `expiresAt` 必須。
  期限なしレコードは交代を駆動しない。マスク生成は `expiresAt`
  除去時に必ず `expiresAtRedacted: true` を付け、鮮度は unknown
  （fresh と表示しない）。標識は期限値・出典・経路を含まないため
  生成側で捏造なしに付与できる（実台帳で期限を持つレコードを
  特定して付与し、pin digest を再生成する）。
- 受入テスト: マスク形 fresh 20/22・unknown 2、実データ形は
  期限2件・標識0件。期限なしスナップショットで R5 が発火しないこと。

## 13. 台帳鮮度の評価時刻（D-07、Perplexity v8）

- 要件: `validate-ledger.mjs` は評価時刻を明示表示し
  `--now=<ISO>` で再現可能にする。鮮度切れのみの失敗は exit 2
  （台帳更新が必要）とし、検証欠陥 exit 1 と区別する。最古レコード
  2026-12-06 は 2027-01-06 に30日窓を出るため、それまでに台帳更新
  するか stale を正しく報告する。日付で無言に赤くなる配線にしない。

## 未実施（配線承認とは別に必要）

- 上記受入テストの実配線での実測、実機確認、外部再検査。
- SOLA Cloudflareビルド／Preview確認、CI全緑（CodeQL含む）の実確認。
- 台帳数値の出典原典・期限の実データ側検証（A2）、PR差分・Previewの
  一次証拠（A5）。これらが揃うまで合格とは言わない。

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
- 既存機構: `scripts/run-common-core-tests.mjs`（期待ファイル18件（最低件数＝実数、合計241件）を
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
  2026-12-06（日付のみ＝UTC 0時扱い）は 2027-01-05 09:00 JST に30日窓を出るため、それまでに台帳更新（F-7 Claude v9訂正。01-06ではない）
  するか stale を正しく報告する。日付で無言に赤くなる配線にしない。

## 未実施（配線承認とは別に必要）

- 上記受入テストの実配線での実測、実機確認、外部再検査。
- SOLA Cloudflareビルド／Preview確認、CI全緑（CodeQL含む）の実確認。
- 台帳数値の出典原典・期限の実データ側検証（A2）、PR差分・Previewの
  一次証拠（A5）。これらが揃うまで合格とは言わない。

## 14. ChatGPT v9 F-05/F-06（配線未実装、文書明記のみ・実装しない）

状態: **未配線のまま。** 本節は前提の明記であり、配線・有効化・
合格のいずれでもない。F-01〜F-04・F-07 は隔離コードで修正済み
（`chatgpt-v9-regression` 12件）だが、以下が実配線で実測できるまで
実行許可として使わない。

- F-05（ゲート配線未実装）: `decideRequestAndConsume` は ORIGIN /
  SOLA の実実行経路（エージェント実行・外部送信・本番公開等）に
  接続されていない。純判定（`decideOps` / `decideRequest` /
  `decideRouting`）の allow を実行許可に流用しないこと。配線時は
  全ての外部効果が単一経路（判定→一括消費→実行）を通ることを
  実測し、迂回経路（直接API呼び出し・旧ボタン経路・cron経由）が
  無いことを受入テストで示す。複合（composite）の外部宛先ステップは
  スキーマに `endpoint` を持ち（`routingStep`）、endpoint付き工程は
  前提不一致ではなく承認必須（approval-required）まで進む
  （E-2、Perplexity v11訂正。旧記載「スキーマにendpointが無くdeny」は
  事実誤認だった）。配線時は工程endpointと実行先の一致を実測し、
  黙って前提検査を緩めない。
- F-06（信頼側供給の配線未実装）: 次の信頼側入力は供給元が未配線。
  ①外部ピン（台帳 digest・消費 head・連鎖 head）の外部アンカー保管と
  更新手順（F-04 で省略は拒否になったが、ピン自体の出所・真正性は
  配線側の責務。データ隣接 pin は外部アンカーではない）。
  ②署名鍵 custody・承認者認証・失効リスト（項目2・3）。
  ③同意フラグ／dataClass／`originSystem` の信頼側確定（項目4・8）。
  ④信頼時刻の供給（台帳検証・承認期限）。配線時は各入力について
  「誰が・どこから・どう改ざん検出するか」を明記し、自己申告値で
  代替した経路が無いことを受入テストで示す。
- 受入条件（共通）: 上記を満たす実配線で、ピン不一致・ピン不在・
  同意偽装・純判定のみでの実行・部分消費が全て理由コード付きで
  拒否され、UIに表示されること。実機（スマホ・タブレット・PC）確認と
  外部再検査で全軸9.0以上・重大0になるまで合格と言わない。


## 15. Claude v9 追加要件（2026-12-31、隔離修正と対）

- F-1 信頼側記述の束縛: 実行入口は `op.targetHash` 省略時も信頼側
  記述子の `targetHash` を操作 digest と照合する。ただし配線側
  記述子は依頼側 op をそのままハッシュせず、実内容と同意ストア
  （同意記録自体に payload digest を持たせる）から組み立てること。
  そうしないと照合は空転する（同意自己申告は配線で潰す）。
- F-3 個人区分の主導: L2/L3 を含む依頼は信頼側 `originSystem`
  必須（欠落・不正は `ORIGIN_SYSTEM_REQUIRED` で blocked）。主導・
  調整役・個人ステップ主導は発生元に固定し、成果物種別（R3）より
  発生元を優先する。**オーナー仕様確認が残る**: lead がデータ移送を
  意味する配線にするなら重大として再検査すること。
- F-4 ハッシュ分割: ルーティング単位は `operationHash`
  （operationDigest）と `payloadDigest`（内容 digest）を別々に持ち、
  全宛先で両方照合する。実行経路の送信単位は両方必須。旧
  `payloadHash`（宛先で意味が変わる）は互換用で、単独では送信を
  実行できない。
- F-6 CI独立ジョブ: `ws` 脆弱性（U-2、別PR）で `npm audit` が赤でも
  common-core テストが走るよう、audit/vitest に直列依存しない独立
  ジョブを置く（隔離案 `.github/workflows/common-core.yml`。action の
  固定方式は既存 ci.yml に合わせて統合時に確認。故意失敗で赤くなる
  ことを実測するまで配線済みと言わない）。
- F-8 配線口の一本化: `createExecutionGate` で公開鍵・ストア・ピン・
  記述子・originSystem を構築時に固定し、依頼経路からは input
  （＋当該依頼の署名済み承認）だけを受ける。ピンは allow の
  `consumedHeadHash` で内部更新し、依頼側から差し替えられない。
- F-10 マスク意味走査: 走査はファイル文字列だけでなくレコードの
  意味（経路構成が読み取れるラベル・定義）と PR 本文も対象にする。
  期限実値を PR 本文へ書かない（編集履歴に残る）。
- F-11 PR本文: 冒頭を現状（差分実物・CI状態）に合わせ、追記型の
  古い節を現状として読ませない。統合時に本文を書き換える。

## 16. v9三者統合の追加要件（2026-12-31、隔離統合と対）

- 上限一本化: 操作・工程・署名レコードは1回64件まで
  （`MAX_OPERATIONS`、S1 validator単一源。理由コードは
  `TOO_MANY_OPERATIONS`／`TOO_MANY_STEPS`のみ）。id／endpoint／
  approvalId文字列は2048文字まで。超過は切り捨てず全体deny／
  blockedで、依頼の再設計が必要。
- 秘密フラグ: 全ルーティング単位（top・各工程、宛先・分類に
  よらず）`containsSecretValue: false`宣言必須。省略は
  `SECRET_FLAG_REQUIRED`でblocked（Perplexity M-1）。
- payload束縛: 実効宛先で判定する。external／modelは
  `payloadDigest`欠落を`GATE_ROUTING_PAYLOAD_DIGEST_REQUIRED`で
  明示、peerは宛先省略でも`payloadHash`＝`payloadDigest`必須、
  localは宣言した`payloadHash`がdigest（またはそのtargetHash）を
  名指ししなければ不一致deny（Perplexity M-2）。実行経路の送信は
  Claude F-4どおり`operationHash`＋`payloadDigest`両方必須で、
  旧`payloadHash`単独では実行できない。
- 承認カード: `payloadType`と`nonce`（16〜2048文字）は必須
  （L-2）。欠落カードはS1・S3とも拒否する。発行側は両方を
  署名対象に含めること。
- 件数由来: テスト241件＝凍結167＋ChatGPT 12＋Claude v9 8＋
  Perplexity・L 12＋Claude v10 14＋Claude v11パッチ 4＋v11回帰 7
  ＝224、＋Perplexity v12 4＝228、＋Perplexity v13 6＝234、
  ＋Perplexity v14 7＝241
  （L-3、表はランナー冒頭）。最低件数は実数と
  一致させ、追加時は同じ変更で上げる。
- 未解決のまま: 実配線・外部ピン保管・鍵custody・承認者認証・
  失効・同意／dataClass／originSystemの信頼側供給・信頼時刻、
  台帳期限2027-01-05 09:00 JSTまでの台帳更新、U-1確認、U-2別PR、
  F-3オーナー仕様確認。合格ではない。


## 17. Claude v10 追加要件（2026-12-31、隔離修正と対）

状態: **未配線のまま。合格ではない。** 以下は破壊的変更を含むため、
配線側が供給できない項目がある場合は有効化しない。

- D-2 audience束縛: 承認カードは署名対象に `audience`
  （`ORIGIN`/`SOLA`、実行・消費を許される側）を持つ。検証側は信頼側
  から期待audienceを必須で渡す（`expectedAudience` / ctx `audience`）。
  `originSystem`（依頼元）で代用しない。旧形式カード（audienceなし）は
  拒否されるため、発行側は再発行が必要。同一approvalIdで内容の異なる
  署名レコードが複数ある場合は曖昧として全て拒否する（後勝ち禁止）。
- D-3 識別子上限: approvalId・requestId・stepId・taskCategory・
  capabilityId・recordId・creator/evaluator・nonce等は256文字まで。
  未知フィールドの理由列挙は64件まで（超過は
  `TOO_MANY_UNKNOWN_FIELDS`）、長キー名は理由へ原文を出さない。
  スナップショット／canonical化にはノード・文字列・合計文字数の予算が
  あり、疎配列の穴と共有参照DAGも数える。超過は名前付き拒否。
- D-4 targetHash再計算: 宣言された `op.targetHash` は承認要否に
  かかわらず再計算した `operationDigest(op)` と一致必須。信頼側記述子も
  自己申告値ではなく再計算digestと比較する。ただしpayloadDigest自体の
  出所（実内容・同意ストアから信頼側が計算すること）は配線責務のまま。
- 消費形式変更: 消費には `targetHash`（hex64）と `audience` が必須で、
  ログentryにも記録する。旧形式ログ（audienceなし）は読取で拒否される
  ため、既存消費ストアがある場合は移行手順を別途決めること（黙って
  読み替えない）。ロック時間optsは有限・範囲内のみ。
- D-10 台帳期限運用: 最古レコードは2027-01-05 09:00 JSTに30日窓を
  出る。更新手順は (1) private側実データを更新し出典・測定日を実測で
  置き換える、(2) digestとpinを再生成する、(3) マスク生成し
  `expiresAtRedacted` を付ける、(4) private側走査で公開ツリー0件を
  確認する、(5) 両形でCLI（`--now` 明示）とテストを実走し、件数と
  条件を併記して報告する。期限を過ぎた台帳は stale（exit 2）として
  正しく報告し、日付を書き換えて延命しない。
- D-11 件数主張の条件: テスト件数は同梱台帳・実行日・形（マスク／
  実データ）を併記する。条件なしの「全件合格」を公開文面に書かない。
- D-9 validator分割は今回見送り（900行超の混在は残る）。分割は挙動を
  変えない別スライスで、総当たり差分0を維持して行うこと。
- 残課題（配線前に判断）: endpointのURL形式・宛先allowlist
  （https限定・userinfo拒否・プライベートIP拒否等）は未実装で、
  配線側の送信先固定と合わせて決める。share経路の
  operationHash/payloadDigest束縛は実行経路ほど強くない。
  実配線・実鍵・CI・Preview・実機・外部再検査は未実施。

## 18. v11外部検査追加要件（2026-12-31、隔離修正と対）

状態: **未配線のまま。合格ではない。** Perplexity E-1〜E-8・Claude
H-3/M-1〜M-3の隔離修正（`TRIAGE_V11_2026-12-31.md`）と対の配線要件。

- E-1 endpoint: 形式検証（https限定・userinfo/fragment拒否・
  localhost／私設・予約IP拒否・単一ラベル拒否）はS1
  `isValidEndpoint` 単一源でS1/S3両ゲートに実装済み。ただし
  **宛先allowlist（許可ホスト一覧）は未実装**であり、形式が正しい
  ことは信頼できる宛先であることを意味しない。配線時は許可ホストを
  信頼側で固定し、DNS解決後のIP再検査（rebinding対策）まで受入
  テストで示すこと。
- E-3 L2 local同意: 最上位・複合工程・直接共有・S3ゲートで同一の
  同意trio（itemConsent＋normalized＋自由文なし）を工程自身に要求
  する形へ統一済み。同意フラグの出所（同意ストアからの信頼側確定）
  は項目4のまま未配線。
- E-4 証拠引用: マスク台帳の `sourceRefs.locator` は
  `private-ledger:<recordId>#n` のレコード固有形とし、同一レコード内
  重複は検証で拒否する。マスク生成手順（private→public）はこの形を
  生成すること。出典原典そのものは公開側に同梱されず、実データ形の
  出典追跡は依然として判定できない。
- E-5 分母陳腐化: 分母はasOf時点値。CLIは `--counts=<json>` 指定時のみ
  陳腐化を検査し、未指定時は「未確認」と明示する。配線・運用では
  現行分母（テスト件数等）を定期供給し、陳腐化を赤として扱うこと。
- E-6 CI証拠: common-coreテストがCIで実行されたことは**未確認**
  （独立ワークフローは403で未push、案文のみ）。ローカル実走とCI実行を
  混同しない。CI配線時は故意失敗で赤くなることと、実行環境
  （node/platform/timezone、M-3でCLI・ランナーが記録）のログ保存を
  受入条件とする。
- E-7 旧ログ: `test-output.log` 3件は現行スイートの実走で再生成し、
  実行環境と件数を冒頭に記録する。古い件数のログを現行証拠として
  引用しない。
- H-3 信頼時刻: `createExecutionGate` は固定時刻（数値）の注入を
  構築時に拒否し、時刻関数のみ受ける。消費側も不正な `now` を
  `TRUSTED_NOW_INVALID` で拒否する（無言の実時刻フォールバックなし）。
  配線時はシステム時計を関数で渡すこと。
- M-1/M-2: 識別子上限256はS3操作id/approvalIdにも適用。理由コードは
  欠落（*_REQUIRED）・過長（IDENTIFIER_TOO_LONG:<field>）・形式不正
  （ENDPOINT_INVALID等）を分離済み。UI表示はこの分離を潰さないこと。

## 19. v12外部検査追加要件（2026-12-31、隔離修正と対）

状態: **未配線のまま。合格ではない。** Perplexity v12
（不合格・重大0・A1 8.6／A3 8.8／A4 8.5／A6 8.5／A7 8.4、
A2／A5判断できない）指摘D-1〜D-6への対応。Claude／ChatGPTの
v12判定は上限のため未取得であり、本節は1者の指摘への対応に
過ぎない。

- D-1 IPv6抜け（実装済み・隔離）: `isValidEndpoint` はIPv6を
  hextet列に展開して判定する。NAT64 `64:ff9b::/96`・6to4
  `2002::/16`・v4互換 `::/96`・v4射影 `::ffff:0:0/96` は埋め込み
  IPv4を再判定し、私設・予約なら拒否（公開埋め込みは許可）。
  ローカル用NAT64 `64:ff9b:1::/48` は埋め込みが公開でも全面拒否。
  残りはグローバルユニキャスト `2000::/3` のみ許可し、その中の
  `2001::/23`（Teredo・ベンチマーク・ORCHID等）・
  `2001:db8::/32`・`3fff::/20`（文書用）を拒否する。これにより
  `100::/64`（破棄用）・`fc00::/7`・`fe80::/10`・`ff00::/8`・
  `5f00::/16` 等の非グローバル空間も拒否される。zone id付き・
  解析不能はfail closed。
- D-2 allowlist／DNS再検査（配線要件・未実装）: 形式検証は信頼
  ではない。配線時は次を全て満たし、受入テストで示すこと。
  (1) 宛先allowlist（scheme・host・portの組）を信頼側コード／
  レビュー済み設定に固定し、payload・承認カードから追加・変更
  できない。ワイルドカードは原則禁止、必要な場合はサブドメイン
  単位で理由を記録する。(2) 接続直前にDNS解決し、A／AAAA
  **全回答**をS1 `isPublicIpAddress`（単一源）で再検査する。
  1件でも私設・予約・埋め込み私設なら接続しない（公開・私設の
  混在回答も拒否）。CNAME連鎖は最終回答まで辿って同じ検査を
  かける。(3) rebinding対策として、検査したIPへ接続を固定
  （pinning）し、TLSのSNI・証明書検証は元のhost名で行う。
  解決と接続の間に再解決しない。再接続・リトライ・リダイレクト
  のたびに (1)(2) をやり直し、リダイレクト先がallowlist外なら
  追わない。(4) 解決失敗・回答0件・検査不能は理由コード付きで
  拒否し、無言で別経路へ落とさない。(5) 受入テスト: 公開hostが
  私設IPへ解決するケース、混在回答、CNAME経由の私設、
  TTL切れ後の差し替え、リダイレクト先allowlist外、の全てが
  接続前に拒否されること。
- D-3 CI証拠（未取得）: ローカル実走はCI証拠ではない。CI配線の
  受入には、(a) ワークフローrunのURL／IDと対象head SHA、
  (b) ジョブログ内のランナー総数行（`[common-core] total N/N`）と
  環境行（node／platform／timezone）、(c) 故意失敗を入れた
  コミットで同ジョブが赤くなる実測、の3点を同一head系列で
  揃えること。独立ワークフロー案は両リポジトリともpush 403で
  未pushのため、現時点でCI証拠は存在しない。案文にはhead SHAと
  総数をジョブログへ残す手順を含めたが、案文の存在をCI実行と
  言わない。
- D-4 台帳期限手順: 最古レコードは2027-01-05 09:00 JSTに30日窓を
  出る（実データ形にはより早い証跡期限もある）。期限前に
  §17 D-10の手順（実データ更新→digest／pin再生成→マスク再生成
  →語彙走査→両形CLI・テスト実走）を完了し、件数・実行日・形を
  併記して報告する。期限を過ぎたら台帳はstale（CLI exit 2）と
  して正しく報告し、測定日・期限を書き換えて延命しない。
  更新が間に合わない場合は「鮮度切れ・合格ではない」と明記した
  まま外部検査へ出し、fresh表示を水増ししない。
- D-5 PR本文: 両PR本文の213/213記載は旧形であり、現行形
  （件数・head・CI未確認・allowlist未実装）と一致しない。本文
  更新はpush権限・承認を伴うため隔離修正では実施せず、差し替え
  文案を照合記録（TRIAGE_V12）に用意する。本文が更新されるまで
  「本文は旧形、headとパッケージが正」と全ての依頼文・記録に
  明記し、本文の件数を証拠として引用しない。
- D-6 未照合記録: Claude v11の残り高2中1低3は内訳未照合のまま
  で、未対応の可能性を残す。Claude／ChatGPTのv12判定は上限で
  未取得。A2／A5は実データ形要約のみのため判断できない、が
  現状である。これらを「対応済み」「合格」と数えず、セッション
  本文を取得したら指摘ごとに実物照合してから次形へ進む。
  未照合が残る間、外部合格は0件のままである。

## 20. v13外部検査追加要件（2026-12-31、隔離修正と対）

状態: **未配線のまま。合格ではない。** Perplexity v13
（不合格・重大0・A1 8.6／A3 8.8／A4 8.4／A6 8.3／A7 8.5、
A2／A5判断できない）指摘F-1〜F-7への対応。1者の指摘への
対応に過ぎず、A2／A5の一次証拠不足は未解消。

- F-1 test-output.log鮮度検査（実装済み・隔離）: ログ3件を
  現行形（234件）で再生成し、冒頭に形・件数・環境を記録する。
  `scripts/check-test-output-logs.mjs` が、モジュール別✔件数＝
  ランナー最低件数合計、✔名が現行テスト源に存在すること、
  冒頭件数の一致を検査し、古いログは非0で落とす。ログは
  ローカル実走の記録でありCI証拠ではない。
- F-2 CI証拠（未取得）: §19 D-3の受入3点（run URL／ID＋
  head SHA、総数・環境行、故意失敗で赤）は未充足。ワーク
  フロー案に証拠保全（ログartifact化・総数grep失敗で赤）を
  追加したが、案文・ローカル実走をCI証拠と言わない。取得は
  push承認後、同一head系列で3点を揃えてから主張する。
- F-3 実データ形実走（未実施）: 実台帳は公開側にないため
  ここでは実行できない。`scripts/check-form-parity.mjs` で
  共有ファイル（コード・テスト・文書）のdigestと形
  （masked／real判定）を出し、両形で同じdigest＋234/234を
  実走して初めて「両形一致」と言う。片形の合格を他形へ
  拡張しない。
- F-4 allowlist／DNS要件（純判定を実装・未配線）:
  `decideEndpointDestination`（S1単一源）が、形式検証＋
  allowlist完全一致（scheme・host・port、ワイルドカード
  エントリは無効）＋DNS全回答の公開性（混在・回答なし・
  私設は拒否）をfail closedで判定する。解決・接続固定
  （pinning）・TLS SNI・リダイレクト再検査は配線義務の
  まま（§19 D-2）。純判定の存在を配線済みと言わない。
- F-5 台帳期限: 最古レコードは2027-01-05 09:00 JSTに30日窓を
  出る。`scripts/check-ledger-deadline.mjs` が期限・残日数・
  stale（exit 2）を読み取り専用で報告する（日付書き換えで
  延命しない）。期限前の更新手順は§19 D-4どおりで、更新
  自体は実データ側の承認作業であり未実施。
- F-6 文書整合: README・本書・ランナーの件数（234件・
  17ファイル）と由来を同一変更で揃え、メタテストで固定する。
  依頼文・Manifest等パッケージ文書の旧状態記述（未push等）は
  追記で上書きせず、現行状態へ書き換えてから次回送付する。
  件数・head・push状態が食い違う文書を証拠にしない。
- F-7 変異／分割／周知: `scripts/mutation-check.mjs` が隔離
  コピーへ代表変異（公開IP判定の常時許可化、allowlist一致の
  常時許可化）を入れ、回帰テストが赤くなることを実測する
  （変異が生き残れば非0）。網羅的変異解析ではない。PR分割は
  「コード＋テスト」「文書・ログ」「ワークフロー（403解消後）」
  の3分割を基本とし、各PRで件数・headを本文へ同期する。
  周知文案は照合記録（TRIAGE_V13）に用意し、本文更新は
  push承認と同時に行う。合格ではない。

## 21. v14外部検査追加要件（2026-12-31、隔離修正と対）

状態: **未配線のまま。合格ではない。** Perplexity v14
（不合格・重大0・A1 8.8／A3 8.7／A4 8.4／A6 8.2／A7 8.3、
A2／A5判断できない）指摘D-1〜D-7への対応。1者の指摘への
対応に過ぎず、A2／A5の一次証拠不足は未解消。件数は241件・
18ファイル（234維持＋v14回帰7）。

- D-1 IPv4先頭ゼロ統一（実装済み・隔離）: 先頭ゼロのIPv4は
  endpoint・allowlist・DNS回答・IPv6埋め込み（`::ffff:012.0.0.1`）
  の全経路で一律拒否し、どの層でも8進等へ再解釈しない。
  `isCanonicalIpv4`（S1単一源）が正規形（先頭ゼロなし10進
  4オクテット）のみを通し、`isValidEndpoint` はURL正規化後の
  hostだけでなく生のauthorityを判定する（`010.0.0.1`→`8.0.0.1`
  のような黙った正規化で通さない）。配線側も接続先IPを
  文字列のままresolverへ渡さず、検査済みIPへ接続固定すること
  （§19 D-2）。正規形でない宛先を「正規化すれば公開」と
  主張しない。
- D-2 CI証拠（未取得）: §20 F-2の受入3点（run URL／ID＋
  head SHA、総数・環境行、故意失敗で赤）は未充足のまま。
  ワークフロー案にhead／base SHA記録と総数 `total N/N` の
  厳密grep（不一致で赤）を追加したが、案文・ローカル実走を
  CI証拠と言わない。独立ワークフローは403で未push。
- D-3 CI赤／base（未解消）: ORIGINのbuild-and-test 2件failureと
  SOLA Cloudflare Preview Failedは原因未確定で、baseは分岐時点
  のmain（現main進行済み・rebase未実施）。マージ検討前に
  現mainへrebaseし、同一baseでbase赤かPR赤かを切り分け
  （base SHA併記）、ジョブログで原因を確定すること。赤を
  「既存起因」と未確定のまま主張しない。common-core独立
  ジョブは無関係な赤に隠れない形を維持する（§9）。
- D-4 台帳STALE（更新未実施）: 実データ形は証跡expiresAt経過で
  STALE、マスク形は30日窓内だがexpiresAtはredactedで未判定。
  `check-ledger-deadline.mjs` はstale理由
  （`staleReason=expiresAt|window-30d`）を明示し、redactedが
  あれば `state=fresh-with-redacted-unknown` と表示して
  「fresh」と言い切らない。期限（2027-01-05 09:00 JST）前の
  実データ更新は別承認作業で未実施。日付書き換えで延命せず、
  STALE形を鮮度ありとして出さない。
- D-5 配線要件（未配線）: 配線は§1〜§20の全受入条件
  （allowlist信頼側固定・DNS全回答再検査・接続固定・TLS SNI・
  リダイレクト再検査・鍵custody・承認者認証・同意出所・
  信頼時刻・既定OFF維持）を同一変更で満たし、実行可能な
  検査と証拠で示すこと。純判定（`decideEndpointDestination`等）
  の存在を配線済み・信頼済みと言わない。配線承認は別途必要。
- D-6 変異拡充（実施済み・隔離）: `mutation-check.mjs` は
  代表変異2件から6件へ拡充（公開IP常時許可、allowlist常時
  一致、正規IPv4判定常時許可、endpoint形式常時許可、DNS回答
  検査除去、台帳STALE無効化）。全件killedを実測するが
  網羅的変異解析ではない。変異が生き残れば非0で落とす。
- D-7 既存公開分（棚卸し要件）: 既に本番公開済みの部分と
  Draft PR内の未公開部分を混ぜて報告しない。公開済み分に
  D-1級の欠陥が含まれるかは本番実体（release SHA・配線状態・
  既定OFF）で確認し、未配線なら到達可能性を根拠付きで明示、
  到達可能なら通常の公開手順（プレビュー検査→承認→公開後
  再検査）で直す。Draftの修正を本番へ反映済みと言わない。
  合格ではない。

# S3 共通CORE硬化スライス（隔離・未配線・合格ではない）

作成：2026-12-30。背景：PR #1972／SOLA PR #17の共通CORE（`modules/common-core/`）は外部再検査で不合格（重大4〜5件）。隔離修正51/51（s1 35件＋s2 16件）に対する次スライスとして、Perplexity外部アドバイス（`../external-advice/PERPLEXITY_CORE_ADVICE_2026-12-30.md`）とGenspark検査の改善案（CI配線／承認署名化／台帳追記型＋原典ハッシュ／性質ベースファジング）のうち、CI配線を除く3点を隔離実装・実証した。

## 状態（重要）
- 本フォルダは**新規隔離フォルダのみ**。既存モジュール・台帳実データは変更していない（既存51/51は再実行して35/35＋16/16を確認、本スライスとは独立）。
- push・マージ・公開・外部送信は行っていない。費用$0、依存パッケージなし（Node標準のみ、Node v24で実証）。
- ここでのテスト合格はTEST-COVERED（隔離）であり、本番進捗・外部合格ではない。**合格と言わない。**

## 内容
- `src/canonical.mjs` — 決定的正規化JSON（厳密部分集合）＋SHA-256＋厳密ISO 8601時刻解析。曖昧な値（非有限数・安全でない整数・undefined・循環・クラスインスタンス）は推測せず拒否。RFC 8785 JCSの完全実装ではない（残課題）。
- `src/normalize-decide.mjs` — 操作正規化層＋Cedar意味論の純関数判定。
- `src/approval-signature.mjs` — Ed25519承認署名・検証・単回消費の試作。
- `src/ledger-chain.mjs` — 台帳ハッシュ連鎖の検証器試作。
- `test/*.node-check.mjs` — 性質ベース＋単体テスト31ファイル。`test-output.log` が実行ログ。

実行：`node --test test/property.node-check.mjs test/approval-signature.node-check.mjs test/ledger-chain.node-check.mjs`

## 1. 操作正規化層と既存decideRoutingとの関係
- 単独操作・操作配列・`{ops:[...]}`・`{steps:[...]}`（複合）をすべて同じ `Op[]` へ正規化し、同じ `decideOps` に通す。ラッパーに外側項目が併記された曖昧入力はUNKNOWNとして拒否（どちらかを黙って落とさない）。
- 判定はCedar意味論：forbidが1つでも成立すればdeny、全操作に明示permitが揃った場合のみallow、それ以外はdeny（default deny、forbid優先、順序非依存。理由一覧も整列して順序非依存）。
- 未知項目は補完しない：未知の種別・宛先・分類は`'UNKNOWN'`、欠落・型不正の真偽値・費用は`null`で残し、常にforbid。未知フィールド（自己申告の`approved:true`等）もforbid。費用は厳密に$0のみ許可（null・非0・負数は承認でも緩まない）。秘密値・L3/L4送信・L4は承認があってもdeny。承認は操作1件に1枚（複数操作での使い回しはdeny）。
- 承認の扱い：操作は`approvalId`だけを持ち、判定側は`ctx.verifiedApprovals`（署名検証を通った承認だけを配線層が登録するMap）と検証側時計`ctx.now`で束縛・期限を見る。ペイロード内の自己申告やペイロード時刻は信頼しない。
- **decideRoutingとの関係（前段ゲート想定）**：本層は既存`decideRouting`（s1 `validator.mjs`、R1安全→R6既定のDYNAMIC判定）の**前段**に置く。①署名検証→②本ゲート判定→③`decideRouting`→④実行直前に承認消費、の順。本ゲートがdenyならblockedとし、ルーティングで上書きしない。本ゲートのallowは実行許可ではなく、`decideRouting`の判定（主導・共有条件・承認要否）も別途通る必要がある。両者は置換関係ではなく、どちらか一方のdenyで止まる。現時点では未配線で、既存挙動は一切変わっていない。

## 2. 性質ベーステスト（自前シード固定PRNG）
mulberry32、seed=20261230、性質ごとに4,000ケース（合計20,000ケース＋複合ケース）。反例は出なかった（初回実行で全通過。ただしP2のdeny母数が全件で自明化していたため、許可可能な操作を約35%混ぜてallow母数236/4,000を確保し再実行した）。
- P1：秘密値またはL3/L4送信は、束縛済み検証承認があってもdeny（単独・複合内とも）。
- P2：単調性。非空の操作集合へ操作を追加してもdenyはallowにならない（空集合はdefault denyだが、操作追加でallowになり得るため単調性の対象外と明記）。
- P3：順序非依存（判定と理由一覧が一致）。
- P4：費用null／欠落／非0／負数／NaN／Infinityはdeny。
- P5：未知分類・未知種別・未知宛先・未知フィールド・真偽値欠落はdeny。
- allow到達可能性も確認（deny一辺倒ではない）。

## 3. 承認署名の試作
- `node:crypto` Ed25519。承認レコード（approvalId／operationType／targetHash／issuedAt／expiresAt／nonce）を正規化JSONへ署名。`targetHash`は操作記述子の正規化ハッシュ（`operationHash`）で、別操作への流用はハッシュ不一致で拒否。
- 検証は検証側時計で行い、期限ちょうどは失効、発行前は無効、TTL上限24時間（s1と整合）。期待するoperationType／targetHashの省略は拒否。署名の改ざん・ペイロード改ざん・別鍵・alg偽装・非正規base64は拒否。
- 単回消費は追記専用ログ（`consumed.log`、1行1消費、fsync付き）＋排他ロックディレクトリで検査と追記を直列化。再利用は`ALREADY_CONSUMED`で拒否。ログ破損（途中行・不正JSON）は例外でfail closed。
- 秘密鍵はテスト用一時鍵（メモリ内生成）のみ。実鍵は作っていない・保存していない。鍵保管（実行プロセスから読めない場所、台帳鍵との分離、承認者の本人認証）は未解決の配線課題。

## 4. 台帳ハッシュ連鎖の試作
- 各エントリ：`seq`＋`prevHash`＋`entryHash`（正規化ハッシュ）＋`source{ref,sha256}`＋`validUntil`＋`supersedes`。訂正は追記＋supersedesのみ、削除・編集なし。
- 検証器が検出するもの：非末尾エントリの書き換え（ハッシュ不一致）、書き換え＋ハッシュ再計算（次エントリのprevHash破断）、中間削除（seq／prevHash破断）、原典内容とのsource.sha256不一致、期限切れ（inactiveとして検出。後継エントリでsupersedeされていればok、未後継の期限切れが残ればok=false）、不正supersedes（未来・不存在・別レコード）、同一recordIdのactive重複、未知フィールド。
- **正直な限界**：末尾エントリの書き換え＋ハッシュ再計算は、外部に固定したheadハッシュ（`pinnedHeadHash`）との照合でのみ検出できる。ピンなしでは検出できないことをテストで明示した（s2のN-08と同型）。台帳実データは変更していない（合成エントリのみ）。

## push承認時に必要な範囲（未実施）
1. 本フォルダ一式（src 4ファイル＋test 3ファイル＋package.json＋README＋test-output.log）を、ORIGIN／SOLA双方へ同一内容の新規モジュール単独束として追加する承認（既存ファイル変更なし、未配線・既定OFFのまま）。
2. CI配線は別承認：既存CI（vitest）は`*.node-check.mjs`を実行しないため、ワークフローへcommon-coreテスト追加の変更が必要（Genspark改善案の残り）。これがないとpushしてもCIで回らない。
3. 配線（前段ゲート接続・署名鍵の保管方式・消費ログの置き場所・headピンの保管先）はさらに別承認。公開は含めない。

## 残課題
- 外部再検査は未実施。本スライス自体も外部検査を受けていない。
- 正規化JSONはRFC 8785 JCSの部分集合（数値表現・Unicode正規化等は未対応範囲を拒否側に倒しているが、他実装との相互運用は未検証）。
- 承認：鍵保管・承認者認証・失効リスト・消費ログの多重インスタンス／多ホスト耐久性、ロック残留（クラッシュ時）時の回復手順が未設計。現状は同一ファイルシステム上の直列化まで。
- 台帳：headピンの保管・更新手順、原典ファイルの入手経路（sourceContents供給）、実台帳（22件）へのseq／prevHash／validUntil付与はデータ変更承認が別途必要。
- ゲートのpermit規則はs1契約の現行解釈に合わせたもので、L2共有条件等の解釈変更時はs1と同時更新が必要（二重管理の解消＝契約JSON単一正本化は未実施）。
- 変異テスト（Perplexity最小実装順序の6）は未実施。

## 外部再々検査対応（2026-12-30、Genspark D1〜D11＋Claude C-1〜C-4、不合格）
- 契約JSON単一正本化：操作種別・STRICT種別・宛先・固定宛先はS1契約から読み込む（`merge` は未知種別としてdeny、正名は `merge-outside-conditional-approval`）。宛先名は `model-inference` に統一。厳密ISO解析もS1単一実装を再輸出。
- C-1/D11：全種別に固定宛先。公開・マージ・課金・外部接続等の外部効果操作は宛先external＋L0／sanitized L1＋束縛承認でのみpermitし、`local` と書いても通らない。L2/L3は外部効果STRICT操作に載せられない。
- C-2：操作は `payloadDigest`（実行側が実内容から計算）を持ち、`targetHash` はゲートが再計算する `operationDigest(op)` と一致しなければ承認無効。分類・種別・宛先・digestの改変でdeny。
- H-3：署名ペイロードはS1承認カードの上位集合（`payloadType` 含む）で、1枚がS1・S3両方を通る。`makeApprovalResolver`／`verifiedApprovalsFromRecords` で検証済み承認を機械的に登録する。`decideRequest` でゲート＋ルーティングを1入口で判定する。
- D4/D5/L-1/L-2：理由整列はコード単位比較、denyには必ずforbid理由、疎な配列もdeny。
- H-4/D8：消費はS1統一ストア（ハッシュ連鎖・fsync・残留ロック回復・headピン）。M-2/F-04：台帳連鎖はheadピン必須（`allowUnpinned` 例外は v9 で廃止）、内外recordId一致、validUntil上限30日。
- テスト31ファイル。未配線のまま、合格ではない。鍵保管・承認者認証・失効・headピン保管・CI配線は残課題。

## 外部再々々検査対応（2026-12-30、SOLA PR #17 Claude Sonnet 5.6、不合格・重大1件）
- 重大（承認束縛オブジェクト未凍結＝承認後改変の亜種）＋probe P1〜P7を照合し隔離修正。承認構築出口（`approvalPayload`／`signApproval`／`resolveSignedApproval`／`verifiedApprovalsFromRecords`値／`normalizeOp`／判定結果）はdeepFreeze、検証側は各項目を1回だけ読む凍結スナップショットを判定し、`operationDigest`再計算照合を維持。getterの読み替え・解決後改変では束縛を変えられない。
- P1：STRICT操作は`irreversible:false`＋固定宛先（local／peer含む）でも束縛承認必須（トップ・工程・L3 local）。P2：`describeOperation`指定時に記述欠落・例外は`OPERATION_DESCRIPTION_REQUIRED`でblocked。P3：`decideRequest`はゲート操作とルーティング単位をid・実効分類・宛先・不可逆・費用・安全/同意フラグ・承認IDで束縛し、不一致は`GATE_ROUTING_*`理由コードでdeny。P5：手組み「正規化済み」操作は正確な形・型でなければdeny。P7：`endpoint`を操作項目化しdigest束縛（宛先差し替えで承認無効）。消費は承認IDごとのO_EXCL原子マーカーを追加（ロック破損時も単回性維持、クラッシュ時はfail closed）。
- 前提として残るもの（理由コード化済み／配線前提）：P4 同意フラグ（itemConsent等）は純関数では真偽を検証できず、配線層が同意ストア由来の値だけを渡すこと。P6 宛先なしルーティング単独は「行き先判定」のみで実行許可ではなく、`decideRequest`経由では秘密フラグ必須（`SECRET_FLAG_REQUIRED`）。`payloadDigest`は実行側が実内容＋宛先endpointから計算すること。記述子（describeOperation）なしではルーティング層はSTRICT意図を知り得ないため、配線では記述子必須＋decideRequest束縛を前提とする。
- テストはS1 49件＋S2 19件＋S3 33件＝101件（既存94件維持＋新規7件）。未配線・合格ではない。CI未追加・Preview未確認・台帳未整備は残課題（別承認）。

## 鍵・ピン保管設計（文書化のみ・未実装・配線は別承認）
- 承認署名鍵（秘密鍵）：実行プロセス（ORIGIN/SOLA本番）からは読めない場所に置く。候補は所有者端末のセキュアストレージ／OSキーチェーン、または外部署名サービス。実行側は公開鍵のみ保持し、署名は所有者の本人認証（端末ロック＋承認画面での明示操作）を経た場合だけ行う。鍵は承認用・台帳用・消費ログ用で分離し、用途をpayloadTypeで束縛する。失効リストと鍵ローテーション手順（旧公開鍵の検証可能期間、失効時刻以降の承認拒否）を配線前に定める。実鍵の生成・保存は本スライスでは行っていない。
- ピン保管：台帳head・消費head・契約（core-contract.json）ハッシュのピンは、書き換え可能な実行環境の外（レビュー済みリポジトリの保護ブランチ、または所有者署名付き設定）に置く。ピン更新は「新head＋根拠（対象PR/測定）＋所有者承認」を1組とし、自動更新はしない。ピン不一致・ピン欠落はfail closed（v9 F-04 で省略自体を拒否。`allowUnpinned` は廃止）。消費ストア全削除はピン照合でのみ検出できるため、ピンの保管先が消費ストアと同一権限であってはならない。
- 承認者認証：承認カードの発行者は所有者本人のみ。認証手段（パスキー等）と、承認画面に表示する操作要約（種別・対象ハッシュの元内容・宛先endpoint・期限）の一致確認を配線設計に含める。秘密鍵・ピンの実値、認証情報はリポジトリ・台帳・ログへ書かない。

## 外部再々々検査対応（2026-12-30、ORIGIN PR #1972 Genspark、不合格・重大2件）
- X-3【高】：`decideRequest`は2入力を突き合わせる。記述子なしではゲート操作からルーティング記述を導出し、記述子ありでは記述種別・対象ハッシュとゲート操作の一致を要求。複合最上位の宛先・不可逆・承認（ゲート操作に対応なし）は前提違反。承認IDはSTRICT以外も一致必須、送信payloadHashは対象ハッシュと一致必須、L2/L3/L4操作でのinterop許可は前提違反。L3はlocal-only・interop不可のまま。
- X-4【高】：項目名をS1へ統一（`zdrRoute`・`modelSendConsent`。旧`zdr`は入力別名として正規化し、競合は未知項目）。L2モデル推論はS3でも`modelSendConsent`＋`zdrRoute`必須（`L2_MODEL_SEND_CONSENT_REQUIRED`／`L2_ZDR_ROUTE_REQUIRED`）。
- X-5【中】：実行入口`decideRequestAndConsume`を追加。allowは承認を統一ストアで消費した後にのみ返し、消費済みは`verifiedApprovals`からも除去するため再判定・リプレイはdeny。消費ストアなしで承認付きallowは返さない。純判定`decideRequest`／`decideOps`は実行許可ではない。
- X-6【中】：`operationDigest`は入力形態によらず正規化後操作のダイジェスト（正規化前後で署名と再計算がずれる罠を解消）。
- X-7【中】：`normalizeOp`は冪等（正規化済み操作の再正規化で`unknownFields:['unknownFields']`にならない）。
- テストはS1 53件＋S2 19件＋S3 37件＝109件（既存101件維持＋新規8件）。未配線・合格ではない。CI未追加・Preview未確認・台帳未整備は残課題（別承認）。

## 外部再検査対応（2026-12-30、SOLA PR #17 v5 Perplexity、不合格・重大1件）
- D-1【重大】：複合最上位L3で工程L4等が素通りしていた件はS1側で修正（工程検査の共通化）。`decideRequest`経由でもL3複合の工程を検査し、L4工程はrouting blocked＋joint deny、承認束縛済みSTRICT local工程はlocal-only＋interop不可でallowとなることを回帰テスト化。
- D-2【高】：外部固定STRICT 7種が両ゲート通過不可だった件はS1側の承認種別導出を修正。全16種（外部固定8種はL0・sanitized L1両方）で同一カードがゲート＋ルーティング＋jointを通過し、別種別カードの代用はdenyとなることを回帰テスト化。
- D-3【中】：L2同意条件をS1・S3で統一し、S3でも項目同意・正規化・自由文の欠落を明示理由（`L2_ITEM_CONSENT_REQUIRED`等）でforbidする（従来の`NO_PERMIT_RULE`暗黙denyを置き換え、判定は不変）。同意5フラグ32通りでS1・S3の可否と理由が一致することを回帰テスト化。
- D-4【低】・D-5【低】はS1側（消費ロック所有者記録、未知理由コードの明示化）。
- テストはS1 58件＋S2 19件＋S3 40件＝117件（既存109件維持＋新規8件）。未配線・合格ではない。CI未追加・Preview未確認・台帳未整備は残課題（別承認）。
## 外部再検査対応・最終統合（2026-12-30、ORIGIN PR #1972 v5 Claude、不合格）
- 転記された重大主張は引用不存在で無効だったが、添付パッチの実在欠陥（H1・H2・H5・H7・H8、H6は連動）は修正前に再現したため取り込んだ。H3／H4（複合L3最上位の工程素通り）はPerplexity D-1で閉じ、統合後にjoint経由でも再確認した。
- H6：`verifiedApprovalsFromRecords` が `issuedAt`／`status`／`costUsd` を落としていた。6項目保持へ変更した（落とすと正規署名レコードがH7で全滅する）。
- H7【中〜高、多層防御】：ゲートの `approvalState` がstatus・costUsd・issuedAt・TTLを見ておらず、rejected・費用999・TTL超過のレコードでallowしていた。S1 `validateApproval` と同じ不変条件をゲートでも再検査し、手組みmapは正規形必須（欠落はfail closed）。
- H8【高】：純判定 `decideRequest` が `ctx.consumeApproval` 経由で承認を消費していた。ルーティングへ渡す前に外し、消費は `decideRequestAndConsume` で1回のみとする。
- テストはS1 59件＋S2 20件＋S3 41件＝120件（既存109件維持＋Perplexity新規8件＋Claude新規3件）。未配線・合格ではない。CI未追加・Preview未確認・外部再検査未実施は残課題（別承認）。

## 外部再検査対応（2026-12-30、ORIGIN PR #1972 v6 Perplexity、不合格・重大0件）
- M-1【中】：複合最上位L2・工程L2で工程が親同意を借用し、S1 routed／S3 denyに分岐していた件はS1側で借用を廃止して修正。`decideRequest` 経由でも、親同意のみではゲートdeny・ルーティングblocked・joint deny、ゲート操作だけに同意を付けても前提不一致＋blocked、工程自身の同意でのみ両ゲートallowとなることを回帰テスト化した。
- L-1【低】（CIランナーの全欠落SKIP）はS1側README参照。R-1（R5発火不能）は既知の設計判断として未変更。
- テストはS1 61件＋S2 20件＋S3 42件＝123件（既存120件維持＋新規3件）。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 外部再検査対応（2026-12-30、SOLA PR #17 v6 Claude、不合格・重大0件）
- F-2【高】：安全条件を1つ壊しても通る変異17件（うち7件はdeny→allow実証）への否定テストが不足していた。新規`test/inspection-gaps.node-check.mjs`（6件）で、S3外部STRICTのL1 sanitized必須、前提束縛の不一致（分類・宛先・費用・不可逆・秘密フラグ・同意系フラグ・承認ID・記述種別・targetHash・送信payloadHash）、S1の承認ID不一致・payloadHash不一致、消費ログ改ざん拒否を、allow基準と対で名前付きassertした。
- F-7【低】：RSA-512鍵（署名64バイト）が「Ed25519」として検証を通っていた。署名・検証とも鍵種`ed25519`を必須化し、`PUBLIC_KEY_NOT_ED25519`／`PRIVATE_KEY_NOT_ED25519`で拒否する。
- F-8【低】：深い入れ子でゲートが`RangeError`を投げていた。正規化・前提・正規化JSONに深さ上限を入れ、deny／`INPUT_TOO_DEEP`に変換する。
- F-10【低】：消費ログ書きかけ時の手動復旧手順（ピン照合付き）をS1 READMEに文書化し、復旧後も消費済みIDが再利用できないことをテストで実演した。自動修復はしない。
- テストはS1 64件＋S2 22件＋S3 48件＝134件（既存123件維持＋新規11件）。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 外部再検査対応（2026-12-30、ORIGIN PR #1972 v7 Claude、不合格・重大2・高2・中1・低1）
- D2【重大】：`consumeSignedApproval`が検証は凍結スナップショット、消費は呼び出し側原オブジェクトを再読していたため、payload getterで同一署名カードを繰り返し消費できた。レコードを1回だけスナップショットし、その同一性で消費する。`decideRequest`の束縛も凍結して前提検査とルーティングで同一物を使う。
- D4【高】：実行入口`decideRequestAndConsume`が手組み`verifiedApprovals` mapだけで実行でき、消費headも返していなかった。承認付き実行は署名レコード（`consumeOpts.signedApprovals`）＋`publicKey`必須とし、ゲート操作の種別・targetHashに束縛して再検証してから消費する。結果は常に`consumedHeadHash`を返し、次回`expectedHeadHash`へピンできる。純判定は従来どおりmap可（実行許可ではない）。
- D6【低】：throwing getter等の敵対的入力が例外として漏れていた。正規化・ゲート・joint・実行・台帳連鎖の全入口でdeny／拒否に変換する。
- CodeQL：テストのRSA鍵を512→2048bit化し、64バイト任意署名の偽装は別assertに分離。未使用変数2件（`rmSync`／`maybe`）を削除。
- テストはS1 66件＋S2 23件＋S3 49件＝138件（既存134件維持＋新規4件）。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 統合（2026-12-30、Claude v7＋Perplexity v7意味統合＋総当たり差分テスト、隔離）
- 総当たり差分テスト`test/cross-product-differential.node-check.mjs`（7件・24,463ケース）を追加し、ランナー`EXPECTED_FILES`へ登録した。主総当たりの不一致は497件→489件（D-OMIT 379→373、D-OMIT-MODEL-CONSENT 2→0、同意キューブ6→0。Claude D1/D3実効宛先で解消、両ゲート通過692件不変、未分類0件）。残る不一致（D-OMIT 373／D-SUPERFLUOUS-APPROVAL 94／D-PEER-IRREVERSIBLE 22／D-OMIT-SECRET 16／D-APPROVAL-SHAPE 192）は特性ピンで固定した未解消の意味差であり、統一入口`decideRequest`は全件denyする。
- Perplexity D6の配線受入要件を`../WIRING_REQUIREMENTS.md`として追加した（配線自体は未実施・別承認）。CodeQL対処（RSA2048・未使用変数削除）は両修正で同一内容のため1回分に統合した。
- テストはS1 68件＋S2 24件＋S3 56件＝148件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## v9三者統合（2026-12-31、ChatGPT＋Claude＋Perplexity、隔離）
- H-1/F-01/F-2【高】：操作配列上限64（S1単一源を再export、二重定義なし）。超過は要素に触れず`TOO_MANY_OPERATIONS`でdenyし、操作は反響しない（UNKNOWNマーカー1件のみ）。id／endpoint／approvalIdは2048文字上限。
- M-2【中】：`payloadDigest`欠落で内容束縛が黙って外れないよう実効宛先で判定（external／modelはdigest欠落を明示、peerは宛先省略でもhash必須、localは宣言hashの名指し必須）。Claude F-4の`operationHash`＋`payloadDigest`分離と併用。
- M-3/F-5【中】：ランナー最低件数を実数（合計199件、12ファイル）に一致させ回帰テストで固定。件数由来表（L-3）はランナー冒頭。
- テストは統合ツリーで199件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

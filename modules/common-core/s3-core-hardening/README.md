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
- `test/*.node-check.mjs` — 性質ベース＋単体テスト31件。`test-output.log` が実行ログ。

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
- H-4/D8：消費はS1統一ストア（ハッシュ連鎖・fsync・残留ロック回復・headピン）。M-2：台帳連鎖はheadピン必須（`allowUnpinned` 明示時のみ例外）、内外recordId一致、validUntil上限30日。
- テスト31件。未配線のまま、合格ではない。鍵保管・承認者認証・失効・headピン保管・CI配線は残課題。

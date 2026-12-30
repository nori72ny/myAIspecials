# S2 能力台帳の実データ化（隔離・読み取りのみ・未配線）

作成：2026-12-30。ノリ指示「レベルアップして下さい。世界のサービスに負けないくらい」（2026-12-30 03:38 JST）の承認不要範囲での隔離準備。
前提：`../FORMAL_POLICY_V1_2026-12-28.md`（DYNAMIC／BROAD／STRICT、完全無料、個人情報非漏洩、学習利用なし）、`../PLAN_COMMON_CORE_2026-12-28.md` のS2定義、`../s1-core-contract/`（能力レコード形式・証拠段階6種・DYNAMIC判定表。暫定値＝分母下限10件・鮮度30日・既定主導ORIGINは2026-12-28にノリ採用済み）。

## 状態（重要）
- 本フォルダは**隔離準備のみ**。ORIGIN／SOLAの既存リポジトリへは未配線で、既存挙動は一切変わっていない。
- push・PR・マージ・公開・外部送信・設定変更は行っていない。費用$0、依存パッケージなし（Node標準のみ、通信なし）。
- ここでのテスト合格はTEST-COVERED（隔離）であり、本番進捗・外部合格ではない。**外部合格は0件、全軸9.0以上のレコードは0件、合格ではない。**

## 内容
- `data/capability-ledger.json` — 台帳（ledgerVersion 0.2.0-s2-shadow-readonly、asOf 2026-12-30T16:34+09:00、22レコード、expiresAt 2/22・taskCategory 17/22付与済み。付与は2026-12-30承認の隔離実施で、pushは別承認）。
  - ORIGIN 11件：エージェント（UNVERIFIED）、コード本番47件37/47（PRODUCTION-VERIFIED）、コードPR #1969外部4.5/10（EXECUTED）、画像追加24件成功3/24（EXECUTED）、音声（UNVERIFIED）、JARVIS本人操作0/12（UNVERIFIED・限定URLのみ）、本物認証PR #1922外部9.28/10・運用8.9（EXECUTED、不合格）、interop 0/2・503（PRODUCTION-VERIFIED）、無料経路Cloudflare 1本（PRODUCTION-VERIFIED、狭い指標のみ）、相棒テスト355/355（TEST-COVERED）、全体目安45/100（UNVERIFIED・目安）。
  - SOLA 8件：回答本番再測定121は149/154（PRODUCTION-VERIFIED、保守側）、外部第23回7.8/10・5軸判断不可（EXECUTED、不合格）、検索・ニュース／分析／資料作成（UNVERIFIED）、計算は本番消費税出典0/1（PRODUCTION-VERIFIED）、個人情報ガードconfirmed拒否1/1（PRODUCTION-VERIFIED、2026-12-06）、全体目安63/100（UNVERIFIED・目安）。
  - shared 3件：マロなし自走実効0/29（EXECUTED）、S1契約隔離テスト18/18（TEST-COVERED、台帳記録時点の値。現行S1テストは35件で台帳側の更新はデータ変更として承認待ち）、外部7者監査合格0/7（EXECUTED）。
  - 証拠段階の内訳：UNVERIFIED 8／CODE-PROVEN 0／TEST-COVERED 2／EXECUTED 6／PRODUCTION-VERIFIED 6／INDEPENDENTLY-PASSED 0。
- `src/ledger.mjs` — 読み込み・台帳検証（S1検証器＋台帳固有の誠実性規則）・集計・鮮度判定・スナップショット変換・シャドウ判定10件の定義と実行。
- `src/validate-ledger.mjs` — CLI。検証結果・内訳・鮮度・シャドウ判定10件を表示し、失敗時は非0終了。
- `test/capability-ledger.node-check.mjs` — Node標準テスト20件（正常系・改ざん拒否・シャドウ判定の期待値・決定性・PR #17再検査probe L1〜L5回帰・expiresAt/taskCategory付与期待値とdigest固定）。
- `test-output.log` — 実行ログ（テスト20/20。検証OK・シャドウ10/10は `src/validate-ledger.mjs` 実行で確認）。

## 実行
```sh
node src/validate-ledger.mjs
node --test test/capability-ledger.node-check.mjs
```

## 台帳の出典・鮮度
- 出典は各レコードの `sourceRefs`（ファイル＋所在）が正。主な出典は `~/MEMORY.md` の「現在地（2026-12-30未明）」と `~/memory/topics/origin-sola-current-status-2026-12-28.md`、計画書 `../PLAN_COMMON_CORE_2026-12-28.md`。数値は出典から転記したものだけで、推定で補っていない。
- `measuredAt` は測定日（UNVERIFIEDは出典記録日）。時刻まで出典で特定できないものは日付のみ。
- 鮮度は採用済み暫定値30日で判定する。asOf時点で22/22件が鮮度内だが、最古は個人情報ガード（2026-12-06）で2027-01-05頃に鮮度切れになる。証跡期限はexpiresAtに付与済みで、無料経路（Cloudflare証跡2026-12-31 20:17 JST）と画像（価格証拠2027-01-07 18:28 JST、次回再確認2027-01-04まで）は期限到達時点で鮮度判定が非freshになる。その他20件は証跡期限の出典が無いためexpiresAt無し（鮮度30日のみ）。
- UNVERIFIEDの分子・分母・測定値はS1検証器の必須項目を満たすための未検証マーカー（`valueSemantics`）であり、実力値ではない。全体目安45/100・63/100も目安であり実測ではない。
- `allAxesMin` は出典が最小軸を特定できる本物認証（運用8.9）のみに付けた。平均・総合点から推定しないため、能力上書き（R5）は現台帳では発火しない。これが正しい状態であり、発火させるために数値を作らない。

## シャドウ判定10件（S3の予行、判定のみ・実行なし）
代表依頼10件をS1判定表へ流し、全件で主導・理由コード・規則IDが出て、検証器合格かつ同一入力で同一出力（決定性）を確認した。
実行単独→ORIGIN（ARTIFACT_EXECUTION）、知識単独→SOLA（ARTIFACT_KNOWLEDGE）、複合は最終成果物側が統括（COMPOSITE_FINAL_ARTIFACT_COORDINATOR、工程別主導つき）、種別不明→ORIGIN（ROUTING_DEFAULT）、費用不明→blocked（COST_NONZERO_OR_UNKNOWN）、L3→local-only（SAFETY_CONFIRMED_LOCAL_ONLY、interop不可）、不可逆・承認なし→approval-required（IRREVERSIBLE_APPROVAL_REQUIRED）、能力上書きの試行（認証9.28／運用8.9・分母1 対 SOLA 7.8・allAxesMinなし）→条件未達で交代なし、画像生成→ORIGIN。
理由なき交代は0件、CAPABILITY_OVERRIDEの発火は0件（全軸9.0以上・分母10以上・鮮度内・UNVERIFIEDでない証拠を持つ能力がまだ無いため）。

## 更新手順
1. 新しい実測（本番再測定・外部検査・実機確認）が出たら、旧レコードを上書きせず、`recordId` に測定日を含む新レコードを追加する。旧レコードは履歴として残すか、鮮度切れとして明記する。
2. 各レコードに証拠段階・測定日・分子／分母または外部点・`metricDefinition`（分母の意味）・`sourceRefs` を必ず入れる。証拠がなければUNVERIFIEDのままにし、数値を捏造しない。
3. 外部点・本番再測定件数・世界比較目安は分母が違うため混ぜない。隔離テスト・限定公開・既定OFF・HTTP 200・テスト合格率を本番進捗と数えない（PLAN証拠規律）。
4. 追加後は `node src/validate-ledger.mjs` と `node --test test/capability-ledger.node-check.mjs` を実行し、両方合格してから台帳版を上げる。テストの期待値（件数・内訳・代表値）も実データに合わせて更新する。
5. 全体目安（45/100・63/100）は実測・証拠で改善が確認できた場合のみ変更し、変更前→変更後と根拠を明記する。見込み・作業中・未公開・未実測では据え置く。
6. 個人情報・認証情報・秘密は台帳に入れない（L1＝能力・検証情報のみ。BROAD共有の対象はこの範囲）。

## 配線（S3シャドウ運用）への接続方法と必要承認
いずれも本S2では未実施で、段階ごとに別途承認が必要（STRICT）。
1. **表示接続（S2の残り）**：台帳シャドウ表示（既定OFF・限定URL）に本JSONを読み取り専用で接続し、表示値が原記録と全件一致すること、実効0/29等の主表示が水増しされないことを確認する。必要承認：push・Preview、表示変更時の公開承認。切り戻しはシャドウOFF。
2. **S3判定シャドウ**：実依頼に対して `decideRouting` の判定だけを台帳へ記録し、実際の主導は従来どおりにする。判定と実績の差分、理由なき交代0件、blocked注入の全停止を蓄積する。必要承認：公開承認（既定OFF→限定ON）。切り戻しはフラグOFF。
3. **実判定への切替**：能力上書きが実際に発火しうる状態（全軸9.0以上・分母10以上・鮮度30日以内・UNVERIFIEDでない証拠）になってから、既定OFF→限定ONの公開承認を経て切り替える。現台帳では発火条件を満たす能力が0件のため、切替を急がない。
4. **両製品への同一内容配置**：S1契約と同様、ORIGIN／SOLA双方へ新規モジュール単独束として追加し、既存ファイルは触らない。TypeScript化する場合は台帳JSONと契約JSONを単一の正とし、両製品で同一ハッシュであることをCIで照合する。
5. interop経由の能力申告・主導受け渡しは本物認証とinterop再開（S5）が前提で、それまでは読み取り・シャドウ範囲に限定する。

## 未検証事項
- エージェント実行・音声・JARVIS本人操作・SOLA検索単独・分析・資料作成は分母付き実測がなくUNVERIFIED。測定方法の固定と実測が次の課題。
- CODE-PROVENのレコードは0件（コード存在のみを能力証拠として数えていないため意図的）。
- 台帳表示への接続（S2受け入れ検査の表示一致確認）は未実施。本S2はデータと検証・シャドウ判定の隔離準備まで。
- 出典は担当報告に基づく記録（MEMORY等）であり、本台帳作成では本番再測定・外部再検査を新たに行っていない。Tavily残枠は温存した。

## 外部検査対応（2026-12-30、台帳の数値は未変更、合格ではない）
- Claude外部検査（#1972）・ChatGPT外部検査（#17）の指摘のうち台帳側を修正：鮮度判定を実行時刻基準・ミリ秒精度化（30日+1ms／30日23時間は鮮度切れ、expiresAt失効も判定）、目安・マーカーの証拠段階引き上げ拒否、measured-countの値と分子の一致、部分件数（例37/47）や全軸9.0未満の外部点のpassed反転拒否、INDEPENDENTLY-PASSEDの作成者／評価者ID自動補完の廃止、スナップショットへpassed・taskCategoryを引き継ぎ（R5はpassed=true必須）。
- 台帳データの数値・段階・記載は変更していない。原典hash照合、expiresAt追加、画像・認証レコードの更新は別工程（残課題）。外部合格は0件のまま、合格ではない。

## 外部再検査対応（2026-12-30、PR #17 Claude Sonnet 5.6、不合格）
- 台帳側の追加修正：外部点は `allAxesMin <= measuredValue` かつ passed には総合点9.0以上も必須（4.5点に全軸9.5を付ける改変を拒否）。`expiresAt`（厳密ISO・測定日より後）・`taskCategory`（非空文字列）・`independent`（boolean）の形式検証を追加し、スナップショットへ `expiresAt` を引き継いでR5でも失効を判定する。
- 原典照合（N-08）：整合的な書き換え（37/47→47/47、目安→本番実測への付け替え、レコード削除、数値ごと作る偽造）は台帳単体では検出できない。`ledgerDigest()` と `validateLedger(ledger, {expectedDigest, expectedRecordIds})` で、レビュー済みコミット／署名付きマニフェスト等の外部アンカーに固定した場合のみ検出できる。アンカー配線は残課題で、台帳ファイル自身から取ったdigestは固定にならない。
- データ未変更の既知ギャップ：`expiresAt` 0/22・`taskCategory` 0/22のまま（追加はデータ変更として承認事項）。このため無料経路レコードは証跡期限2026-12-31 20:17 JSTを過ぎても30日鮮度内なら fresh と出て、R5は台帳スナップショットからは発火しない。分母1の passed（無料経路1/1等）は狭い指標の定義どおりで、R5の分母下限10により上書きには使われない。
- テストは19件（再々検査対応で+3件）。台帳の数値は未変更、外部合格0件、合格ではない。

## 外部再々検査対応（2026-12-30、台帳の数値は未変更、合格ではない）
- スナップショットに `source:'capability-ledger'` と `recordId` の出所を付け、S1 R5は信頼側 `opts.capability` 経由の台帳解決済みスナップショットのみ受け付ける（依頼内インライン能力値は拒否）。シャドウ10件も能力値をペイロード外へ移した。
- 台帳の未知項目・レコード未知項目を拒否し、`provisionalThresholds` が契約JSONと一致しない台帳を拒否する。
- 既知ギャップは不変：`expiresAt` 0/22・`taskCategory` 0/22、出典原典未同梱のため外部はA2を採点できない。数値・段階・記載は変更していない。外部合格0件、合格ではない。
- 注意（Claude M-3）：ORIGINは公開リポジトリのため、台帳の内部状況メモを公開側へ置く意図はpush前に要確認。

## 外部再々々検査対応（2026-12-30、ORIGIN PR #1972 Genspark、X-8）
- X-8【中】R5（能力上書き）は実データでは発火不能、は既知のまま明記する：現台帳22件に`taskCategory`・`expiresAt`は0/22、`allAxesMin`は本物認証（運用8.9・分母1）のみで、全軸9.0以上・分母10以上・鮮度30日以内・passed=true・同一taskCategoryを満たす組は0件。したがって台帳スナップショットからR5は発火せず、シャドウでも`CAPABILITY_OVERRIDE`は0件。これを発火させるための数値作成・分類付けはしない。発火可能化は、実測（全軸9.0以上）と台帳データ変更（taskCategory・expiresAt追加）の承認が揃った後の別工程。
- シャドウ判定はS1の記述必須化（X-1）に合わせ、実行側記述（通常local-read、shadow-08はproduction-publish）を信頼側optsで渡す。台帳データは無変更。テスト19件維持。合格ではない。
## 外部再検査対応・最終統合（2026-12-30、ORIGIN PR #1972 v5 Claude、不合格）
- H5【中・正直さ】：`allAxesMin` がexternal-score以外のレコード（measured-count等）でも通っていた。`ALL_AXES_MIN_ONLY_FOR_EXTERNAL_SCORE` で拒否する。実台帳はexternal-score 1件のみが `allAxesMin` を保持し、検証OKを維持する。
- 台帳データ（`data/capability-ledger.json`）は無変更。数値・段階・記載は変更しておらず、INDEPENDENTLY-PASSED 0件・全軸9.0以上0件のまま。
- Perplexity分（SOLA PR #17 v5、D-1〜D-5）にS2の変更はなく、本統合でもS2はH5のみ。
- テスト20件（既存19件維持＋新規1件）、シャドウ判定10/10 valid＋deterministic。S1 59件＋S2 20件＋S3 41件＝120件。未配線・合格ではない。CI未追加・Preview未確認・外部再検査未実施、台帳データ（expiresAt・taskCategory）未付与は残課題（別承認）。

## 台帳データ付与（2026-12-30 16:34 JST承認・隔離実施、pushは別承認、合格ではない）
- 付与案（`ledger-expiry-proposal-20261230/`）どおり、expiresAt 2件（無料経路 `origin-chat-free-route-20261229`＝2026-12-31T20:17:00+09:00、画像 `origin-image-additional24-20261228`＝2027-01-07T18:28:00+09:00）とtaskCategory 17件を付与した。証跡期限の出典が無い20件にはexpiresAtを付けず、全体目安2件＋shared所有3件にはtaskCategoryを付けていない。数値・証拠段階・passed・allAxesMinは変更していない。
- 画像レコードのnotes旧期限（2026-12-31 20:17 JST・PR #1970未マージ未公開）を、新期限2027-01-07 18:28 JST（PR #1970公開で延長、次回再確認2027-01-04まで）へ更新した。
- 台帳版上げ：ledgerVersion／package.json version とも 0.1.0-s2-shadow-readonly → 0.2.0-s2-shadow-readonly、asOf を承認時刻2026-12-30T16:34:00+09:00へ更新。digest再固定：canonical `ledgerDigest`＝`9c39cf11ce20c95d3adfc3786eacfe6e503413328196c8ae9b3b9f60bd8ed216`（テストに固定）、台帳ファイルsha256＝`5e2c10d176f0f9d4b8a0e9903b25b476ea5ff72b38c68ce4e80770f8fa1e5a2e`、md5＝`9d0734426beefd385b35ed519f084922`。外部アンカー配線は未実施のまま（N-08残課題）で、同梱内のdigest固定は外部アンカーではない。
- 効果は期限側：無料経路は2026-12-31 20:17 JST到達で、画像は2027-01-07 18:28 JST到達で鮮度判定が非freshになる（境界は排他的）。従来の「証跡期限を過ぎても30日鮮度内でfresh」という既知ギャップはこの2件について解消した。
- R5（CAPABILITY_OVERRIDE）は付与後も発火0件（全ペア314通り走査）。ORIGINとSOLAで同一taskCategoryの組は0組、allAxesMin保持は認証8.9の1件のみ（分母1・passed=false）。加えて構造的矛盾が残る：R5は既定主導側（mine）にもpassed=trueとallAxesMin<9.0を同時に要求するが、台帳検証はallAxesMinをexternal-scoreのみに許し、そのpassed=trueには全軸9.0以上を要求するため、台帳経由のmineは両条件を満たせず、実測が揃っても現行規則のままではR5は発火不能。本付与では設計変更をせず、この矛盾の明記のみとする。mine側条件の設計変更は別途承認事項。
- 基盤系6件（jarvis-operation／authentication／interop-session／chat-route／companion-app／privacy-guard）のtaskCategoryは台帳の検索・表示用ラベルで、R5比較対象ではない前提。現行スキーマに「R5対象外」フラグは無く、追加はスキーマ変更の承認事項。シャドウ依頼側の語彙（code／market-analysis／image）と台帳語彙（code-generation／analysis／image-generation等）の統一も未実施で、別途判断事項。
- テスト20件（既知ギャップ期待値を付与後の期待値へ更新、件数維持）、シャドウ判定10/10 valid＋deterministic、CAPABILITY_OVERRIDE発火0件。S1 59件＋S2 20件＋S3 41件＝120件。未配線・合格ではない。push・マージ・公開・CI・Preview・外部再検査は未実施（別承認）。上記の外部検査対応各節にある「expiresAt 0/22・taskCategory 0/22」「台帳データ無変更」は付与前の履歴記録であり、現行データは本節が正。

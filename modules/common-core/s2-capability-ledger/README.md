# S2 能力台帳の実データ化（隔離・読み取りのみ・未配線）

作成：2026-12-30。ノリ指示「レベルアップして下さい。世界のサービスに負けないくらい」（2026-12-30 03:38 JST）の承認不要範囲での隔離準備。
前提：`../FORMAL_POLICY_V1_2026-12-28.md`（DYNAMIC／BROAD／STRICT、完全無料、個人情報非漏洩、学習利用なし）、`../PLAN_COMMON_CORE_2026-12-28.md` のS2定義、`../s1-core-contract/`（能力レコード形式・証拠段階6種・DYNAMIC判定表。暫定値＝分母下限10件・鮮度30日・既定主導ORIGINは2026-12-28にノリ採用済み）。

## 状態（重要）
- 本フォルダは**隔離準備のみ**。ORIGIN／SOLAの既存リポジトリへは未配線で、既存挙動は一切変わっていない。
- push・PR・マージ・公開・外部送信・設定変更は行っていない。費用$0、依存パッケージなし（Node標準のみ、通信なし）。
- ここでのテスト合格はTEST-COVERED（隔離）であり、本番進捗・外部合格ではない。**外部合格は0件、全軸9.0以上のレコードは0件、合格ではない。**

## 内容
- `data/capability-ledger.json` — 初期台帳（asOf 2026-12-30T03:39+09:00、22レコード）。
  - ORIGIN 11件：エージェント（UNVERIFIED）、コード本番47件37/47（PRODUCTION-VERIFIED）、コードPR #1969外部4.5/10（EXECUTED）、画像追加24件成功3/24（EXECUTED）、音声（UNVERIFIED）、JARVIS本人操作0/12（UNVERIFIED・限定URLのみ）、本物認証PR #1922外部9.28/10・運用8.9（EXECUTED、不合格）、interop 0/2・503（PRODUCTION-VERIFIED）、無料経路Cloudflare 1本（PRODUCTION-VERIFIED、狭い指標のみ）、相棒テスト355/355（TEST-COVERED）、全体目安45/100（UNVERIFIED・目安）。
  - SOLA 8件：回答本番再測定121は149/154（PRODUCTION-VERIFIED、保守側）、外部第23回7.8/10・5軸判断不可（EXECUTED、不合格）、検索・ニュース／分析／資料作成（UNVERIFIED）、計算は本番消費税出典0/1（PRODUCTION-VERIFIED）、個人情報ガードconfirmed拒否1/1（PRODUCTION-VERIFIED、2026-12-06）、全体目安63/100（UNVERIFIED・目安）。
  - shared 3件：マロなし自走実効0/29（EXECUTED）、S1契約隔離テスト18/18（TEST-COVERED）、外部7者監査合格0/7（EXECUTED）。
  - 証拠段階の内訳：UNVERIFIED 8／CODE-PROVEN 0／TEST-COVERED 2／EXECUTED 6／PRODUCTION-VERIFIED 6／INDEPENDENTLY-PASSED 0。
- `src/ledger.mjs` — 読み込み・台帳検証（S1検証器＋台帳固有の誠実性規則）・集計・鮮度判定・スナップショット変換・シャドウ判定10件の定義と実行。
- `src/validate-ledger.mjs` — CLI。検証結果・内訳・鮮度・シャドウ判定10件を表示し、失敗時は非0終了。
- `test/capability-ledger.node-check.mjs` — Node標準テスト10件（正常系・改ざん拒否8ケース・シャドウ判定の期待値・決定性）。
- `test-output.log` — 実行ログ（検証OK、シャドウ10/10、テスト10/10）。

## 実行
```sh
node src/validate-ledger.mjs
node --test test/capability-ledger.node-check.mjs
```

## 台帳の出典・鮮度
- 出典は各レコードの `sourceRefs`（ファイル＋所在）が正。主な出典は `~/MEMORY.md` の「現在地（2026-12-30未明）」と `~/memory/topics/origin-sola-current-status-2026-12-28.md`、計画書 `../PLAN_COMMON_CORE_2026-12-28.md`。数値は出典から転記したものだけで、推定で補っていない。
- `measuredAt` は測定日（UNVERIFIEDは出典記録日）。時刻まで出典で特定できないものは日付のみ。
- 鮮度は採用済み暫定値30日で判定する。asOf時点で22/22件が鮮度内だが、最古は個人情報ガード（2026-12-06）で2027-01-05頃に鮮度切れになる。Cloudflare・画像価格の証跡期限2026-12-31 20:17 JSTを過ぎたら、無料経路と画像のレコードは失効として扱い直すこと。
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

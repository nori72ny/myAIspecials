# S1 共通AI CORE契約（隔離・シャドウ・未配線）

作成：2026-12-28。ノリ承認「S0に加えS1共通CORE契約の隔離準備も承認します」（2026-12-28 08:16）に基づく隔離準備。
前提：`../FORMAL_POLICY_V1_2026-12-28.md`、`../PLAN_COMMON_CORE_2026-12-28.md`、`../DIAGNOSIS_AND_PLAN_V1_2026-12-28.md`。

## 状態（重要）
- 本フォルダは**隔離準備のみ**。ORIGIN／SOLAの既存リポジトリへは未配線で、既存挙動は一切変わっていない。
- push・PR・Preview・本番公開・外部送信は行っていない。費用$0、依存パッケージなし（Node標準のみ）。
- ここでのテスト合格はTEST-COVERED（隔離）であり、本番進捗・外部合格ではない。

## 内容
- `contract/core-contract.json` — 機械可読契約の正本定数。
  - データ分類 L0〜L4 と interop `none`／`possible`／`confirmed` 写像（未知分類はconfirmedへfail closed）。
  - STRICT承認：1カード1操作、対象ハッシュ束縛、期限、消費、費用$0は承認でも緩まない。
  - 証拠段階：UNVERIFIED／CODE-PROVEN／TEST-COVERED／EXECUTED／PRODUCTION-VERIFIED／INDEPENDENTLY-PASSED。
  - 能力台帳レコード形式と、能力実測による主導上書きの条件。
  - DYNAMIC判定表：R1安全 → R2不可逆 → R3成果物種別 → R4複合分解 → R5能力実測上書き → R6既定。理由コード必須。
- `contract/core-contract.schema.json` — JSON Schema（draft 2020-12）。構造の契約。意味判定（期限・消費・写像・判定表）は検証器が担う。
- `src/validator.mjs` — 依存ゼロ検証器。`validateShareRequest`／`validateApproval`／`validateEvidenceClaim`／`validateCapabilityRecord`／`decideRouting`／`validateRoutingDecision`／`interopContainsPersonal`。
- `test/core-contract.node-check.mjs` — Node標準テスト（正常系・拒否系・境界）。
- `test-output.log` — テスト実行ログ。

## 実行
```sh
node --test test/core-contract.node-check.mjs
```

## 判定の要点
- L3／L4は共有・外部送信とも常時拒否。秘密の値そのものは分類によらず拒否。
- L2の相手共有は、項目単位同意＋正規化項目＋自由文なしの3条件。外部送信は拒否し、モデル推論入力のみ同意＋ZDR経路で許可。
- 承認は、期限ちょうどで失効、消費済み再利用不可、対象ハッシュ不一致不可、操作数1以外不可、費用非0・不明は承認済みでも拒否。
- 主導交代（能力上書き）は、既定主導が全軸9.0未満かつ相手が9.0以上で、双方とも鮮度・分母・証拠段階の条件を満たす場合のみ。理由コードと証拠参照なしの交代は検証器が拒否する。
- 費用非0・不明の依頼はblocked。L3は送信なしの場合のみlocal-only、L4・未知分類はblocked（2026-12-30再々検査で統一）。

## 暫定値（2026-12-28にノリ採用済み）
- 能力上書きの分母下限10件、鮮度30日は2026-12-28にノリが採用した。変更する場合は改めて承認を取る。
- 未知・同点時の既定主導ORIGINも同日に採用済み。実行系／知識系を既定重みとする解釈（衝突C1）で運用する。

## 将来の配線方法（いずれも別途承認）
1. ORIGIN／SOLA双方へ、同一内容の新規モジュール単独束として追加する（既存ファイルは触らない）。push・Previewは承認後、公開は含めない。
2. シャドウ運用：実依頼に対して判定だけを台帳へ記録し、実際の主導は従来どおり。判定と実績の差分、理由なき交代0件、blocked注入の全停止を確認する（S3）。
3. 能力台帳の実データ接続（S2、読み取りのみ）の後、既定OFF→限定ONの公開承認を経て実判定へ切り替える。
4. 切り戻しは新規ファイル除去またはフラグOFFで原状回復できる形を維持する。
5. TypeScript化する場合は、契約JSONを単一の正とし、両製品で同一ハッシュであることをCIで照合する。

## 残課題
- JSON Schema自体の検証は構造確認まで（外部バリデータ未使用、依存ゼロ優先）。配線時に既存CIの検証手段へ寄せる。
- 台帳・interop・承認配達への接続はS2〜S5の範囲で、本S1では未実施。

## 外部検査対応（2026-12-30、未配線・既定OFFのまま、合格ではない）
- Claude外部検査（Draft PR #1972、不合格 A1 3.5/A2 6.0/A3 5.0/A4 4.0/A5 8.5/A6 4.0/A7 5.0、欠陥F0〜F13）とChatGPT外部検査（SOLA Draft PR #17、不合格、重大欠陥F-01〜F-05）の修正を適用した。再検査は未実施で、合格ではない。
- 安全側の既定（2026-12-30採用）：承認TTL上限24時間／能力上書き（R5）は双方とも同一taskCategory・証拠段階EXECUTED以上・passed=true・evidenceRef必須（TEST-COVEREDでは上書き不可）／L0・L1・L2の外部送信とモデル推論送信はすべて承認必須（payloadHash束縛、L1はsanitized必須、費用$0必須）。相手（peer）共有のみ承認不要。
- `decideRouting` はL2共有条件（項目同意・正規化・自由文なし・秘密値なし）と明示destinationの共有検査を迂回できない。複合タスクは工程単位で不可逆・外部送信・費用・データ分類・承認を検査する。`validateApproval` はexpectedOperationType／expectedTargetHashの省略を拒否する。`validateRoutingDecision` は判定の全項目一致を要求する（改ざん・余分な項目を拒否）。
- `src/consume.mjs` は単回消費の部品のみで**未配線**。実行直前に消費を配線するまでは、同一承認カードの再利用を判定関数だけでは止められない（残課題）。
- CI：既存CI（vitest）は `*.node-check.mjs` を実行しない。common-coreテストをCIへ追加するにはワークフロー変更が別途必要（今回の承認範囲外のため未実施、残課題）。

## 外部再検査対応（2026-12-30、PR #17 Claude Sonnet 5.6、不合格・重大5件）
- 再検査結果：不合格（A1 4.0／A2判断できない（構造6.0）／A3 6.0／A4 5.0／A5判断できない／A6 4.0／A7 7.0）。Draft解除・マージ・公開いずれも不可。上記「再検査は未実施」はこの再検査で置き換わる。合格ではない。
- 検査者パッチ案（全体構造検査・承認再利用検出・L2自由文省略拒否・外部点整合）を隔離適用し、追加で次を修正した：工程の `irreversible`／`costUsd` 明示必須（省略は未知としてblocked）、工程ID重複・未知destination・複合工程なし・未知finalArtifactKindの拒否、L2工程は自前の同意必須（上位の同意を借りられない）、L2モデル推論も自由文省略拒否。
- 時刻（N-06）：承認期限・証拠鮮度は信頼できる時計（配線層のシステム時刻、テスト／シャドウでは固定注入 `opts.now`）で判定し、依頼ペイロードの `input.now` は信頼しない。ペイロード時刻が欠落形式・5分超のずれならblocked（5分は2026-12-30の安全側既定、配線前に要確認）。`opts.now` にペイロード由来の値を渡してはならない。
- 日時形式（N-11）：承認の発行・期限と時計はタイムゾーン付き厳密ISO 8601のみ（非ISO文字列・TZなし・2026-02-30等の繰り上がり日付は拒否）。測定日 `measuredAt` のみ日付のみ（UTC深夜）を許す。
- 判定順の正確化：費用・不可逆フラグ・全体構造検査（工程の秘密値／未知分類／費用／承認再利用）をL3 local-only等の早期returnより前に行う。複合はR4を単独種別R3／R5より前に判定する。
- テストは35件（既存28件は工程入力に `irreversible:false, costUsd:0` の明示を追加して維持、新規7件がprobe P1〜P12相当）。未配線・既定OFFのまま、外部再々検査は未実施で合格ではない。

## 外部再々検査対応（2026-12-30、Genspark D1〜D11＋Claude C-1〜C-4、不合格・重大各4件）
- 信頼境界を分離：依頼ペイロードは `approvalId` 参照のみ。承認レコードは `opts.resolveApproval`（署名検証済みだけ返す）、期待する操作束縛は `opts.describeOperation`／`opts.expected*`／`opts.stepApprovals`（実行側が実操作から算出）、能力スナップショットは `opts.capability`（台帳解決済み＋出所必須）で渡す。ペイロード内の `expectedOperationType`／`expectedTargetHash`／`capability` は拒否。自作カードだけでは不可逆・送信は通らない。
- 許可リストは契約スキーマから生成し全階層で未知項目を拒否（入れ子steps、誤記キー、`approved:true` 等）。`requestId` 必須。工程の実効分類は全体と工程の高い方（降格申告不可）。L3の送信宛先・L4・未知分類はblocked。STRICT操作を `irreversible:false`＋宛先なしで申告してもblocked。L2/L3を外部効果操作に載せることは宛先申告によらず拒否。
- `model-inference` を承認種別に追加し、外部送信=`external-send`／モデル推論=`model-inference` でS1・S3統一（同一カードで両ゲート通過可）。targetHashは裸のhex64のみ、日時は秒必須・小数3桁までの厳密ISOでS1・S3単一実装。
- 消費は `src/consume.mjs` の統一ストア（追記型ハッシュ連鎖ログ＋fsync＋残留ロック回復＋headピン照合）。S3も同じストアを使う。ログ全削除はheadピンなしでは検出できない（配線時にピンをレビュー済み場所へ固定すること）。
- テスト44件。未配線・既定OFFのまま、外部再々々検査は未実施で合格ではない。CI未実行（ワークフロー変更は別承認）。

## 外部再々々検査対応（2026-12-30、SOLA PR #17 Claude Sonnet 5.6、不合格・重大1件）
- 承認束縛オブジェクトの凍結：契約・スキーマ、操作束縛（describeOperation結果）、承認レコードの凍結スナップショット、判定結果をdeepFreeze。各項目は1回だけ読み、承認後の改変・getter読み替えで束縛を変えられない。検証側は凍結確認＋対象ハッシュ照合を行う。
- STRICT操作は`irreversible:false`＋固定宛先（local／peer含む）でも束縛承認必須。記述子欠落・例外は`OPERATION_DESCRIPTION_REQUIRED`、宛先ありで秘密フラグ省略は`SECRET_FLAG_REQUIRED`でblocked（前提違反の理由コード）。
- 消費ストアに承認IDごとの原子マーカー（O_EXCL）を追加し、ロック破損時も単回性を維持。
- テスト49件（既存44件維持＋新規5件）。未配線・合格ではない。鍵・ピン保管設計はS3 READMEに文書化（未実装）。

## 外部再々々検査対応（2026-12-30、ORIGIN PR #1972 Genspark、不合格・重大2件）
- X-1【重大】：信頼できる操作記述（`opts.describeOperation`、または既知の操作種別を持つ短縮束縛）を全ルーティング単位で必須化した。記述なし・null・例外・種別不明は`OPERATION_DESCRIPTION_REQUIRED`でblocked。`irreversible:false`＋`destination:'local'`と申告しても、記述がSTRICT種別（data-delete等6種）なら束縛承認必須のまま。複合の最上位は、宛先・不可逆・承認を自ら宣言する場合のみ記述必須（工程は常時必須）。
- X-2【重大】：peer共有の費用例外を廃止。`validateShareRequest`は宛先によらず`costUsd===0`必須（5・`'free'`・省略・nullは`COST_NONZERO_DENIED`）。
- X-5【中】：`opts.consumeApproval(approvalId)`（単一）／`opts.consumeApprovals(ids)`（複数・一括）を渡すと判定と単回消費が結合し、再判定（リプレイ）は`APPROVAL_CONSUMPTION_FAILED`でblocked。複数承認を単一コールバックだけで消費しようとすると部分消費防止のため`APPROVAL_BATCH_CONSUMPTION_REQUIRED`で何も消費せずblocked（v9 F-07）。消費APIは外部headピン`expectedHeadHash`必須（v9 F-04）。コールバックなしの純判定は実行許可ではない。`validateRoutingDecision`は消費しない。
- X-9【低】：`reasonCode`→`ruleId`対応を単一表`REASON_RULE`にし、判定は表から組み立てる。組ずれは`REASON_RULE_MISMATCH`で拒否（複合の既定統括は`COMPOSITE_DEFAULT_COORDINATOR`／R4）。
- テスト53件（既存49件維持：ヘルパーが実行側記述を明示し、peer共有入力に`costUsd:0`を明示。新規4件）。未配線・合格ではない。

## 外部再検査対応（2026-12-30、SOLA PR #17 v5 Perplexity、不合格・重大1件）
- D-1【重大】：複合最上位L3のlocal-only早期returnが工程検査を素通りしていた（工程L4・承認なしSTRICT工程がlocal-only）。工程検査を共通化し、L3経路・最上位承認必須経路でも必ず実行する。L3複合の宛先未宣言工程は暗黙localとして検査し（秘密フラグは工程か最上位で明示必須）、非local宣言工程は拒否。最上位×工程の分類直積25組を回帰テスト化。
- D-2【高】：外部固定STRICT 7種（production-publish等）が、S1の承認種別一律`external-send`導出のため両ゲートを通過できなかった。実行側が記述したSTRICT種別の固定宛先が送信宛先と一致する場合はその種別で承認を束縛する（記述なしは従来の宛先既定、固定宛先が違う種別は不一致で拒否）。全16種が同一カードで両ゲート通過することをS3側で回帰テスト化。
- D-3【中】：L2モデル推論の同意条件をS1・S3で統一。項目単位同意＋正規化項目＋自由文なし＋`modelSendConsent`＋`zdrRoute`の5条件すべて必須（上記「モデル推論入力のみ同意＋ZDR経路」は本項で置き換わる）。32通り全組合せで両ゲート一致を回帰テスト化。
- D-4【低】：消費ロックに所有者記録（pid＋乱数トークン＋ホスト名）を追加。古く見えても所有プロセスが生きているロックは奪わず、期限切れ＋所有者消滅（または所有者記録なし）の場合のみ回復する。解放は自分のトークンのロックだけを消し、マーカー作成前・ログ追記前に所有権を再確認して喪失時は`CONSUMED_LOCK_LOST`で中止する。pid再利用・別ホストではfail closed側に倒れる（手動除去が要る場合がある）。
- D-5【低】：未知の理由コードを無言でR1にしない。内部では`UNKNOWN_REASON_CODE`へ明示変換し、判定検証でも同名エラーで拒否する。
- テスト58件（既存53件維持：L2モデル入力に項目同意・正規化を明示。新規5件）。未配線・合格ではない。CI未追加・Preview未確認・台帳未整備は残課題（別承認）。
## 外部再検査対応・最終統合（2026-12-30、ORIGIN PR #1972 v5 Claude、不合格）
- 転記された重大主張（存在しないファイル・関数・項目の引用による「L0申告でdelete承認迂回」）は実物照合で再現せず無効。ただし添付パッチが指す実在欠陥は修正前に再現したため、実在分だけを取り込んだ。不合格自体は覆らない。
- H1：`snapshotFrozen` が `__proto__` キーを落としていた。own propertyとして保持し、未知項目 `UNKNOWN_FIELD:__proto__` としてblocked／denyする。
- H2：不可逆でない・非STRICT・非送信単位に付けられた不要な承認IDが未検証のまま消費されていた（他人のカードの焼却）。`APPROVAL_NOT_APPLICABLE` でblockedし、消費しない。
- H3／H4（複合L3最上位でL4工程・承認なしSTRICT工程が素通り）は上記Perplexity D-1の工程検査共通化で閉じる（Claude版の重複実装は入れていない）。統合後にL4工程blocked・STRICT工程承認必須を再確認した。
- テスト59件（既存53件維持＋Perplexity新規5件＋Claude新規1件）。S1 59件＋S2 20件＋S3 41件＝120件。未配線・合格ではない。CI未追加・Preview未確認・外部再検査未実施は残課題（別承認）。

## 外部再検査対応（2026-12-30、ORIGIN PR #1972 v6 Perplexity、不合格・重大0件）
- M-1【中】：複合最上位L2・工程L2（同一分類）のとき、工程が親の項目同意・正規化・自由文なしを借用してS1はrouted、S3ゲートは同一工程をdenyする分岐があった（工程分類省略・低分類宣言で実効L2の場合、部分借用も同様）。同意・秘密フラグは工程自身の宣言のみで判定し、親からの借用を廃止した（分類の継承＝引き下げ禁止は維持）。工程自身の同意があれば従来どおりrouted、local工程は同意不要のまま。S3側でもjoint一致を回帰テスト化した。
- L-1【低】：CIランナー `scripts/run-common-core-tests.mjs` が `modules/common-core` 全欠落時にSKIP・exit 0だった。ランナーとモジュールは同一PRで入るため欠落は異常としてFAIL（exit 1）にし、期待3モジュール（s1/s2/s3）各々にテストファイルが無い場合もモジュール名を挙げてFAILする（1モジュール削除で無言に件数が減らない）。
- R-1（R5発火不能）は既知の設計判断として未変更。L-2（PR本文の旧数値）はpush時に本文を現行値へ更新すること（本差分には含まれない）。
- テスト61件（既存59件維持＋新規2件）。S1 61件＋S2 20件＋S3 42件＝123件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 外部再検査対応（2026-12-30、SOLA PR #17 v6 Claude、不合格・重大0件・高2・中3・低5）
- F-1【高】：外部効果STRICT種別で`destination`を省略すると、秘密フラグ・L1 sanitizedの送信検査を素通りし承認も消費されていた。送信検査の起動条件を、依頼側の宛先宣言ではなく実行側記述種別の固定宛先（local以外）に変更した。宛先省略時は`SECRET_FLAG_REQUIRED`／`L1_SANITIZED_REQUIRED`でblockedし、消費しない。残る穴：宛先省略時に`payloadHash`は要求しないため、配線は`decideRequestAndConsume`限定とすること。
- F-3【中】：CIランナーをスクリプト位置基準の解決にし、期待テスト6ファイル（`inspection-gaps`追加）を名前で必須化した。別cwd実行でも実スイートが走り、1ファイル削除でもFAILする。
- F-5【中】：R5の構造矛盾を設計修正した。`caseCount`（評価ケース数）と`inspectionCount`（検査回数）を分離し（スキーマ・台帳検証・スナップショット）、上書きされる側（mine）は`passed=false`＋`allAxesMin<9.0`の台帳表現可能な状態で発火条件を満たす。引き継ぐ側は従来どおり`passed=true`必須。現台帳データには`caseCount`が無く実測も揃わないため、実データでの発火は依然0件（数値作成はしていない）。
- F-6【低】：`artifactKind:'unknown'`経路の`requiresApproval`固定falseを、他経路と同じ式（不可逆またはSTRICT）にした。
- F-8【低】：深い入れ子（2万段）で`RangeError`が漏れていた。`snapshotFrozen`に深さ上限64を入れ、全入口で`INPUT_TOO_DEEP`のblocked／拒否に変換する。
- F-9【低】：非STRICT種別（local-read/write→peer、peer-share→local）の固定宛先不一致がS1で素通りしS3と食い違っていた。宣言宛先と固定宛先の不一致は全種別でblockedする。
- F-10【低】消費ログ復旧手順（自動修復はしない）：末尾に改行のない書きかけ行があると以後の消費は全て`CONSUMED_LOG_TRUNCATED_LINE`でfail closedになる。復旧は手動で、(1) 書き込み側を全て止める、(2) `consumed.log`と`ids/`をそのまま複写して保全する、(3) 完全な行だけの接頭辞を`readConsumedLog`で検証し、そのhead（最終行`entryHash`）が外部ピン（配線側が保持する`expectedHeadHash`）と一致することを確認する。一致しない場合は切り捨てず、改ざん・欠落として扱いエスカレーションする、(4) 一致した場合のみ末尾の書きかけ部分だけを取り除く（完全な行はバイト単位で不変、`ids/`マーカーは消さない＝書きかけ時点で消費済みだった承認は焼けたまま再利用不可）、(5) `expectedHeadHash`=接頭辞headで再開し、消費済みIDが`ALREADY_CONSUMED`になることを確認する。手順は`inspection-gaps`テストで実演済み。
- テスト64件（既存61件維持：route／step基本入力とboundStepに`sanitized:true`等を明示、R5期待値をF-5設計へ更新。新規3件）。S1 64件＋S2 22件＋S3 48件＝134件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 外部再検査対応（2026-12-30、ORIGIN PR #1972 v7 Claude、不合格・重大2・高2・中1・低1）
- D1【重大】：L2・`model-inference`で`destination`を省略すると、`modelSendConsent`／`zdrRoute`／`payloadHash`なしでroutedしていた。宛先省略時は実行側記述種別の固定宛先を実効宛先とし、その宛先の共有検査を全て適用する（top／step共通）。F-1の残る穴（宛先省略時payloadHash不要）は閉じた。
- D3【高】：L3・`peer-share`で`destination`を省略するとlocal-onlyを返していた。実効宛先がlocal以外なら送信としてblockedする（top／step共通）。L3 local種別は従来どおりlocal-only。
- 承認カード自体の欠落・期限切れ・不一致は、宛先宣言の有無によらず`approval-required`に統一した（共有条件違反はblocked）。`payloadHash`と束縛targetHashの不一致は、宛先宣言時は承認束縛失敗として`approval-required`、宛先省略時は下記統合D3でblocked。
- D2【重大】／D6【低】：非plainオブジェクト（カスタムprototype・クラス）のgetterが判定と消費で違う答えを返せた。`snapshotFrozen`は非plainを拒否し、全入口で例外でなく拒否／blockedに変換する。trusted opts・束縛・消費optsは各項目を1回だけ読む。
- テスト66件（既存64件維持＋新規2件）。S1 66件＋S2 23件＋S3 49件＝138件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## 統合（2026-12-30、Claude v7＋Perplexity v7意味統合＋総当たり差分テスト、隔離）
- Perplexity D1：工程の宛先省略は実行側記述種別の固定宛先、無ければlocal（S3前提束縛と同義）。従来のpeer既定でlocal L2工程にpeer同意を要求していた分岐を解消し、model／external工程の省略によるlocal格下げはClaude D1/D3の実効宛先で防ぐ。N-07の借用ケースは明示peer形へ更新。
- Perplexity D3：宛先省略のexternal／model固定種別は`payloadHash`必須＋束縛targetHash一致が必須で、不一致・欠落は`PAYLOAD_HASH_REQUIRED`／`PAYLOAD_HASH_MISMATCH`でblocked（top／step共通）。
- Perplexity D4：`expiresAtRedacted: true`（スキーマのcapabilityRecord／capabilitySnapshot）を追加。期限除去スナップショットは鮮度を証明できずR5上書きに使えない。実マスクデータへの標識付与は未実施（マスク生成側＋ピン再生成が必要）。
- テスト68件（Claude 66件＋Perplexity新規2件）。S1 68件＋S2 24件＋S3 56件（総当たり7件含む）＝148件。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

## v9三者統合（2026-12-31、ChatGPT＋Claude＋Perplexity、隔離）
- M-1【中】：秘密フラグは全ルーティング単位（top・各工程、宛先・分類によらず）必須。省略は`<stepId>:SECRET_FLAG_REQUIRED`でblocked。影リクエスト（S2）の工程にも明示した。
- H-1/F-01【高】：工程数上限は`MAX_OPERATIONS`（64、S1単一源）で、超過は`TOO_MANY_STEPS`でblocked。id／endpoint文字列は2048文字上限。
- L-2【低】：承認カードの`payloadType`・`nonce`を必須化（スキーマrequiredにも追加）。欠落は`UNKNOWN_PAYLOAD_TYPE`／`NONCE_TOO_SHORT`で拒否し、S3署名検証と一致させた。
- テストは統合ツリーで199件（由来表はランナー冒頭）。未配線・合格ではない。push・マージ・公開・外部再検査は未実施（別承認）。

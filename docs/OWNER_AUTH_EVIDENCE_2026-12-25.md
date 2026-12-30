# 本物認証（所有者セッション）証拠・移行計画 — 2026-12-25

対象: Draft PR #1922（旧 #1914 は superseded としてクローズ、影配線 S1+S2+S5）。
外部再検査（ChatGPT、2026-12-26）総合 7.8/10 不合格への証拠整備。
本書に秘密値は含まない。
合格とは言わない。マージ・本番公開・必須化 ON は本書の範囲外で、別承認が必要。

## 1. 認証方式

- 対象はノリさん個人専用の ORIGIN。本人確認は「生成秘密（パスフレーズ）」方式で、
  各端末の初回にパスフレーズを入力し、以後はセッション Cookie で保持する
  （2026-12-25 10:03 オーナー承認: 生成秘密を保管・各端末初回入力、セッション 7 日／上限 30 日）。
- サーバーが保持するのはパスフレーズの scrypt ハッシュのみ
  （ランダムソルト付き v2 形式 `scrypt$v2$N=131072,r=8,p=1$<salt>$<hash>`、
  64 バイト。固定ソルトの旧形式は受理しない）。
  平文はサーバー・リポジトリ・ログのどこにも置かない。照合は `timingSafeEqual`。
- 入力の上限 512 文字。空・非文字列・上限超過は単一コード `OWNER_AUTH_FAILED`（401）で、
  失敗理由を区別して返さない（列挙防止）。

## 2. セッション／トークン設計

- Cookie 名 `__Host-origin-owner`、属性 `Path=/; HttpOnly; Secure; SameSite=Strict`。
  `__Host-` 接頭辞の要件（Secure・Path=/・Domain なし）を満たす。
- トークンは `base64url(payload).base64url(HMAC-SHA256)`。payload は
  `{v:1, kind:"owner-session", sid, iat, authAt, exp, epoch}`。sid は 16 バイト乱数。
- 有効期間: スライディング 7 日、初回認証（authAt）から絶対上限 30 日。
  更新しても authAt は維持され、上限を超えた更新は拒否される。
- 検証は署名・形式・sid 長・時刻（exp、未来 iat/authAt は 30 秒の時計ずれ許容のみ）・
  絶対上限超過をすべて確認し、1 つでも外れれば未認証として扱う。
- 鍵ローテーション: `ORIGIN_OWNER_SESSION_SECRET_PREVIOUS` がある間だけ旧鍵でも検証する。
  新規発行は常に現行鍵。旧鍵を外せば旧セッションは即失効する（切り戻し手段）。
- 重要操作の再認証判定: authAt から 15 分以内のみ「新しい認証」とみなす
  （`isFreshOwnerAuth`、必須化段階で重要操作に適用予定）。
- CSRF: SameSite=Strict（第一）＋ sid 束縛 CSRF トークン `x-origin-csrf`（第二、
  HMAC で sid に束縛、他 sid では通らない）＋同一 Origin 完全一致（第三）。
  CSRF 全メソッドゲート（既定 OFF）とは独立で、両方 ON の最終確認は必須化段階で行う。
- Cookie 重複・空・過大（トークン 2048 文字超、ヘッダ 16KB 超）は拒否する。

## 3. サーバー側認可箇所（現状と未配線）

- 現在配線済み: `POST /api/owner/session/login`、`POST /api/owner/session/logout`、
  `GET /api/owner/session/status` の 3 経路のみ（`src/server/ownerSessionRouter.ts`、
  `createOriginApp.ts` でマウント）。
- 既存経路（画面承認・interop・消費系 API 等）の受理条件は一切変えていない。
  これは意図的な影配線であり、必須化（S3/S4）で初めて認可条件に組み込む。
- 未認証連鎖の 2 入口（browser-approval／interop session）は別スイッチで無効化済み
  （PR #1907 本番公開・503 実測済み）。本物認証の必須化と同時に解除する計画で、
  それまでは一時停止を維持する。

## 4. 既定 OFF 仕様（証明）

- スイッチ `ORIGIN_OWNER_AUTH_ENABLED` は正確な文字列 `'true'` のときだけ有効。
  `'TRUE'`・`' true'`・`'true '`・`'1'`・`'yes'`・`'on'`・空・未設定はすべて無効
  （テストで固定）。
- 有効でも秘密 2 件（`ORIGIN_OWNER_SESSION_SECRET` 32 バイト以上、
  `ORIGIN_OWNER_PASSPHRASE_SCRYPT` v2 形式）が揃わなければ
  503 `OWNER_AUTH_NOT_CONFIGURED` で fail-closed。旧鍵が不正形式でも同様。
- 鍵分離: セッション秘密が operator／approval／interop の各秘密と一致したら
  構成不正として 503（流用禁止をコードで強制）。
- 無効時: login／logout／status は 503 `OWNER_AUTH_DISABLED`、authenticated は false。
  既存経路は不変（テストで `/health` 200 を確認）。画面は節と理由を常時表示し、
  無言失敗にしない。
- レート制限: login は IP 別 5 回／分＋全体 10 回／分を共有ストアで数える。
  status・logout は 60 回／分。超過は 429 `OWNER_AUTH_RATE_LIMITED`。
  画面は平易な文言で案内する。

## 5. 締め出し防止・復旧導線

- 影配線の間はログインしなくても通常利用に影響がないことを画面に明記した。
- パスフレーズを忘れた場合、この画面からは復旧できないこと、再発行はサーバー設定の
  管理者がハッシュを差し替える形であることを画面に明記した
  （本人以外が再発行できない設計であることの明示）。
- セッション切れ時は status が未認証を返し、画面は再ログイン欄に戻る。
  有効期限と再ログイン期限（絶対上限）の両方を表示する。
- 失敗時表示: 401「パスフレーズが違います」、403「この画面からはログインできません」、
  429「試行が多すぎます」、503 は無効理由、通信失敗は再確認ボタン付き。
  入力したパスフレーズは送信後に即消去し、保存・表示しない。
- 未確認: モバイル幅での実画面、実機での往復。必須化前に確認する。

## 6. テスト一覧と未カバー領域

対象テスト（本 PR のファイル）:

- `src/server/ownerSessionAuth.test.ts`: スイッチ完全一致（類似値 7 種の拒否含む）、
  構成 fail-closed（短い秘密・不正ハッシュ・大文字 hex・不正旧鍵・鍵流用 3 種）、
  パスフレーズ照合（正・誤・未指定・空・非文字列・過大）、発行→検証、改竄・期限切れ・
  形式不正・過大・未来発行の拒否、スライディング更新と絶対上限、鍵ローテーション、
  再認証窓、CSRF sid 束縛、Cookie 属性・重複・空・過大の拒否。
- `src/server/ownerSessionRouter.test.ts`: 既定 OFF で login／logout／status 503 と
  既存経路不変、未構成 503、別 Origin 403（login・logout）、誤／欠落／非文字列
  パスフレーズの単一 401 と Cookie 非発行、ログイン→Cookie 属性→status→logout 失効、
  改竄・重複 Cookie の未認証、レート制限 429。
- `src/components/OwnerLoginSettings.test.tsx`: 503 理由表示、ログイン→ログアウト往復と
  入力消去、401 表示、復旧案内と影配線注記、429 案内。

未カバー（正直な明記）:

- Preview 実測 (a)〜(e) は確認済み（第 11 節）。
- 実機（Pixel 9a・iPad Air）での往復、モバイル幅、外部検査の合格は未了。
- 必須化後の認可（S3/S4）・CSRF ゲート同時 ON・監視／ログの実運用は未実装。
- 共有ストアの実DB（マイグレーション適用後の本番相当環境）での往復は未確認。
  テストは注入ストアとSQLモックで固定した。

## 7. 切り戻し手順

1. 即時 OFF: `ORIGIN_OWNER_AUTH_ENABLED` を削除または `'true'` 以外にする。
   login／logout／status は即 503 になり、既存経路は影配線前と同一に戻る。
2. 全セッション失効: `ORIGIN_OWNER_SESSION_SECRET` を差し替え、旧鍵
   （`..._PREVIOUS`）を置かない。発行済み Cookie はすべて検証に失敗する。
3. パスフレーズ再発行: 新しい生成秘密の scrypt ハッシュへ
   `ORIGIN_OWNER_PASSPHRASE_SCRYPT` を差し替える（平文は保管経路のみ）。
4. コード切り戻し: 本 PR のマージコミットを revert する。既存経路の受理条件を
   変えていないため、revert で通常利用は影響を受けない。
- いずれも本番公開・必須化の前後で使える。費用 $0。

## 8. 段階的有効化計画

- S1 認証コア／S2 ログイン API／S5 ログイン画面: 本 PR（既定 OFF 影配線）。
- 次: 実DBマイグレーション適用（Supabase 適用先プロジェクトへの
  アクセス権確認が先）→ 外部再検査（全軸 9.0 以上が合格条件）。
  レート制限テストの時刻依存フレーク修正と CI 全緑確認は
  head `28803a7f` で完了済み（第12節）。
- S3/S4 必須化: 画面承認・interop 等の認可条件へ所有者セッションを組み込み、
  CSRF 全メソッドゲートと同時 ON の最終確認を行う。Preview で本番と同じ検査を通す。
- 必須化 ON＋無効化解除: 本番秘密の登録（生成秘密を保管・各端末初回入力）、
  段階的に有効化し、監視（401／429／503 の発生、ログイン成功率）を見ながら進める。
  異常時は第 7 節の即時 OFF で切り戻す。
- 各段階でオーナーの明示承認を取る。必須化 ON は本書の承認範囲に含まれない。

## 9. 外部再検査 P0/P1 への構造修正（2026-12-25 17:57 承認分）

外部再検査（ChatGPT）総合 7.5/10 不合格への対応。合格とは言わない。

- P0-1 ログアウト後リプレイ: logout で sid の SHA-256 ハッシュをサーバー側
  失効レジストリへ登録し、同一 Cookie 再送を未認証にする（テスト固定）。
  全インスタンス一括失効は `ORIGIN_OWNER_SESSION_EPOCH` 引き上げ（旧 epoch
  トークンは全拒否、テスト固定）。制約: 失効レジストリはプロセス内で
  サーバーレス複数インスタンス間では共有されない。必須化（S3/S4）前に
  共有ストア（台帳 Durable Objects 等）への移行を必須条件とし、それまでは
  epoch 引き上げが確実な失効手段であることを明記する。
- P0-2 scrypt: 固定ソルト旧形式（hex のみ）の受理を廃止し、ランダムソルト
  付き v2 形式 `scrypt$v2$N=131072,r=8,p=1$<salt>$<hash>` のみ受理
  （fail-closed。既存 Preview 登録は再登録が必要で、未再登録の間は 503）。
  同一パスフレーズでもハッシュが異なることをテスト固定。照合は約1秒/回で、
  レート制限と併せて総当たりを抑える。
- P0-3 レート制限: IP 別 5回/分に加え、インスタンス全体 10回/分の
  グローバル上限を追加（IP 分散対策、単独利用前提）。制約: インメモリのため
  インスタンス間では共有されない。必須化前に共有ストア化を必須条件とする。
- P1 スライディング期限: status で残り TTL 半分未満なら実際に再発行する
  配線を追加（sid/authAt 維持、絶対上限 30 日内のみ）。境界をテスト固定。
- P1 CSRF 実適用: logout は sid 束縛 `x-origin-csrf` ヘッダ必須とし、
  欠落・不一致は 403 で失効も Cookie 削除もしない（テスト固定）。
  画面はログイン/status 応答のトークンをメモリ保持して送信する。
  保護対象 API への CSRF 実検証は必須化（S3/S4）段階で適用する。
- 未確認のまま: Preview 実測 (c)〜(e)、実機、外部再々検査。
  (c)〜(e) は v2 形式での Preview 再登録後に実施する。

## 10. 外部再々検査への対応: 共有ストア化と証拠整合（2026-12-25 20:02 承認分）

外部再々検査（ChatGPT）総合 7.8/10 不合格への対応。合格とは言わない。

- 共有ストア実装: `src/server/ownerSessionSharedStore.ts`。既存の無料
  Postgres 基盤（MCP 接続ストアと同じ `POSTGRES_URL` / `DATABASE_URL` /
  `SUPABASE_DB_URL`、新規課金・新規サービスなし）へ、失効レジストリ
  （sid の SHA-256 ハッシュ＋期限）とログイン試行カウンタ
  （キーhash＋固定窓、原子 upsert）を移した。マイグレーションは
  `supabase/migrations/20261225200000_origin_owner_session_store.sql`
  （RLS 有効、service_role のみ、平文・Cookie値・IP平文は保存しない）。
  マイグレーションの実DB適用は本書の範囲外で、必須化前に適用・確認する。
- 容量問題の解消: 期限前の失効情報は削除しない（掃除は期限切れのみ）。
  プロセス内レジストリも満杯時は最古を消さず、記録できなければ
  logout は 503 で fail-closed（成功と言わない）。
- 障害時: ストア障害は login／logout／status とも 503
  `OWNER_AUTH_STORE_UNAVAILABLE`（fail-closed）。
- 必須化条件: `ORIGIN_OWNER_AUTH_REQUIRE_SHARED_STORE='true'` では
  Postgres 共有ストアが無い限り 503。必須化（S3/S4）時にこのスイッチを
  ON にすることを必須条件とする。DB 未構成の影配線ではプロセス内
  ストアに落ちる（単一インスタンス限定であることを明記）。
- テスト追加: 共有ストア単体（期限・原子カウント・SQL・障害時）、
  2 インスタンス間で logout→別インスタンスでリプレイ拒否、全体上限
  11 回目 429、ストア障害・必須スイッチ不足で 503。
- 証拠整合: 本書の旧記述（固定ソルト・N=16384・hex 形式・レート制限の
  旧仕様・payload 項目）を現行実装へ全面整合した。
- 未確認のまま: Preview 実測 (c)〜(e)、実DB往復、実機、外部再検査、
  重要 API への認可・再認証適用（S3/S4）。

## 11. Preview 実測 (c)〜(e) 完了と秘密削除（2026-12-26）

Draft PR #1922（head `d9db36f5`）の Preview デプロイのみで実測した。
Production には接触していない。合格とは言わない。

- 事前: v2 形式ハッシュ（scrypt N=131072, r=8, p=1、ランダムソルト）を
  Preview スコープの `ORIGIN_OWNER_PASSPHRASE_SCRYPT` へ登録し、
  `ORIGIN_OWNER_AUTH_ENABLED`・`ORIGIN_OWNER_SESSION_SECRET` も
  Preview スコープのみで設定して再発行。途中、ハッシュ形式の誤登録で
  認証が有効化されない状態を1回観測し、正しい v2 形式へ修正した
  （形式不正では有効化されない fail-closed の実例）。
- (c) 設定「連携・安全」の本人確認パネルでログインし、
  「ログイン中です」表示を確認。
- (d) ページ再読込後、`/api/owner/session/status` が
  `authenticated: true` を返し、UI でもログイン中表示が維持された。
- (e) ログアウト後、UI がログイン画面に戻り、status が
  `authenticated: false` を返した。
- 実測後、Preview スコープの3変数すべてを削除し、再発行して
  status が `OWNER_AUTH_DISABLED` / `authenticated: false` を
  返すことを確認した。秘密値は本書・報告に含めていない。
  Preview 専用秘密は本番へ流用しない。
- レート制限テストの時刻依存フレーク（60秒固定窓の分境界跨ぎで
  429 期待が 401 になる）へのテスト側修正を本更新と同時に push した。
  判定は `[401×5, 429]` 全列固定で緩めていない。本番コードは不変更。
- 未確認のまま（第11節時点）: 実DBマイグレーション適用と実DB往復
  （2026-12-26、Supabase 適用先プロジェクトへのアクセス権が
  確認できず未適用）、実機、モバイル幅、
  重要 API への認可・再認証適用（S3/S4）。
  外部再検査と CI 全緑はその後確認済み（第12節）。

## 12. フレーク修正 push・CI 内訳・外部再検査（2026-12-26）

合格とは言わない。外部再検査（ChatGPT）は総合 7.9/10 不合格
（前回 7.8/10 から +0.1、合格条件の全軸 9.0 以上まであと 1.1 点）。

- SHA の区別: Preview 実測 (c)〜(e) は head `d9db36f5` で実施（第11節）。
  その後の head `28803a7f` との差分は
  `src/server/ownerSessionRouter.test.ts`（レート制限テストの
  時刻固定化、判定は `[401×5, 429]` 全列固定で緩めていない）と
  本書の2ファイルのみで、本番コードは不変更。
  本節の追記自体を push すると head はさらに進むため、
  本節の SHA は「本節追加前の head」を指す。
- CI 内訳（head `28803a7f`、2026-12-26 に GitHub で再取得）:
  17 件完了・failure 0（success 14 / skipped 2 / neutral 1）。
  前回 failure の build-and-test (24.x) と
  Verify Quality & Code Guidelines はともに success へ回復。
  skipped 2 件（Generate CHANGELOG & GitHub Release、
  Verify main SHA in Vercel production）と neutral 1 件（Scorecard）は
  成功に数えない。
- P1 完全固定時計化: 外部再検査の指摘を受け、`Date.now` を窓中央の
  定数へ完全固定するテスト側修正を本更新と同時に push した
  （判定は不変更、本番コード不変更）。隔離実測では対象テスト
  14 件が連続20回・並列4プロセスとも全合格だった。
  本更新後の外部再検査は未測定。
- 未確認のまま: 実DBマイグレーション適用と実DB往復、実機、
  モバイル幅、重要 API への認可・再認証適用（S3/S4）、
  外部再検査の合格（現状 7.9/10 不合格）。

## 13. P0証拠整備: 最新head対応・実行ログ・CI内訳・CodeQL整理（2026-12-26）

合格とは言わない。外部再検査（ChatGPT）は総合 8.5/10 不合格
（前回 7.9/10 から +0.6、合格条件の全軸 9.0 以上まであと 0.5 点。
軸名は検査側の代替観点で、正式軸との一致は保証されていない）。
本節は追記前 head `d330d222132d219284b3cf93c27951d02e9fdbce` に対する
証拠であり、本節と実行ログの push で head はさらに進む。
新 head の CI 内訳は push 後に別途再取得して報告する（本節では
新 head の結果を主張しない）。

- SHA の対応関係（旧実績と最新 head の区別）:
  Preview 実測 (c)〜(e) は head `d9db36f5`（第11節）。
  フレーク修正・CI 内訳・完全固定時計化は head `28803a7f`（第12節）。
  `d9db36f5`→`28803a7f`→`d330d222` の各差分は
  `src/server/ownerSessionRouter.test.ts`（テスト側の時刻固定化のみ、
  判定 `[401×5, 429]` 全列固定は不変更）と本書の2ファイルのみで、
  本番コードは不変更。したがって Preview 実測の対象である本番コードは
  `d330d222` でも同一であり、実測結果は現 head の本番コードにも
  そのまま対応する。テスト・文書の差分は下記ログと CI で裏付ける。
- 連続・並列実行ログ: `docs/OWNER_AUTH_TEST_RUN_LOG_2026-12-26.md`
  に、実行コマンド・Node v24.22.1・連続20回と並列4プロセスの
  各終了コード（全24回 exit 0）・所要時間・生ログを保存した。
  件数確認の単独実行は Tests 14 passed (14)、exit 0。
  失敗・スキップ・タイムアウトなし。時計モックは各テストで
  restore する実装である。
- CI 内訳（head `d330d222`、2026-12-26 に GitHub check-runs 再取得）:
  17 件完了・failure 0（success 14 / skipped 2 / neutral 1）。
  skipped・neutral は成功に数えない。
  - success 14: CodeQL、build-and-test (22.x)、build-and-test (24.x)、
    isolated-session、Artifact isolation (chromium / webkit / firefox)、
    postgres-concurrency (16 / 18)、Secret scanning (Gitleaks)、
    Dependency Review、Verify Quality & Code Guidelines、
    Analyze (javascript-typescript)、Scorecard Analysis
  - skipped 2: Generate CHANGELOG & GitHub Release
    （https://github.com/nori72ny/myAIspecials/actions/runs/51882136650/job/160408994300）、
    Verify main SHA in Vercel production
    （https://github.com/nori72ny/myAIspecials/actions/runs/51882136650/job/160408994229）
    ※いずれも main 向けジョブで PR では実行されない
  - neutral 1: Scorecard
    （https://github.com/nori72ny/myAIspecials/runs/160403848448、
    main 側2構成が PR に無い旨の警告。成功とは数えない）
  - 代表実行URL: build-and-test (24.x)
    https://github.com/nori72ny/myAIspecials/actions/runs/51882136650/job/160403815966 、
    Verify Quality & Code Guidelines
    https://github.com/nori72ny/myAIspecials/actions/runs/51882136680/job/160403723299 、
    CodeQL https://github.com/nori72ny/myAIspecials/runs/160404987241
- CodeQL「Missing rate limiting」指摘の整理: 初期実装では
  login/logout/status の3経路にレート制限ガードが無く指摘を受けた。
  現在は3経路すべてに `express-rate-limit` ガード
  （`ownerSessionRouter.ts` の `sessionRateLimitGuard`、60回/分、
  超過時 429 `OWNER_AUTH_RATE_LIMITED`）を適用済みで、加えて
  ログイン試行自体に IP別5回/分＋全体10回/分の共有ストア
  カウンタ（固定窓、超過時 429）がある。head `d330d222` の
  CodeQL check は success で「No new alerts in code changed by
  this pull request」であり、本 PR の変更コードに対する新規指摘は
  残っていない。残る制約は、ガード自体はプロセス内であり
  複数インスタンス間では共有されないこと（試行カウンタ側は
  共有ストアだが実DB未適用のため現状はプロセス内フォールバック）。
  必須化（S3/S4）前に実DB適用と複数インスタンス実測が必要な点は
  未確認のままである。
- 未確認のまま: 実DBマイグレーション適用と実DB往復・
  複数インスタンス実測、実機（Pixel 9a / iPad Air）・モバイル幅、
  重要 API への認可・再認証適用（S3/S4）、
  外部再検査の合格（現状 8.5/10 不合格）。

## S3/S4 影配線: 重要API発行口への所有者セッション認可（2026-12-26、隔離実装）

外部再検査で未接続とされた S3/S4 の隔離実装。合格とは言わない。
push・マージ・公開・必須化ON・実DB適用は本節の範囲外で、別承認が必要。

- 実装: `src/server/ownerSensitiveGate.ts` を `createOriginApp.ts` で
  ログインAPIと同一の共有ストア実体を使って配線した。対象は未認証連鎖の
  発行口2件のみ: `POST /api/agent/v3/browser-approval` と
  `POST /api/interop/v1/session`。発行物は短命（承認2分・interop 10分）で
  消費側は発行物検証を既に持つため、発行口の認可で連鎖を閉じる。
  operator資格情報・interop Bearerで認証する経路はCookie認証ではないため
  対象外（CSRFも適用外）であり、受理条件は変えていない。
- 既定OFF: `ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE` が正確な `'true'` でない
  限り一切介入しない。既存の無効化スイッチ（browser-approval／interop
  session の503）はそのまま維持される。
- ON時の fail-closed 条件: 所有者認証無効・未構成は503、共有ストアが
  Postgresでない場合（失効がインスタンス間で共有できない）も503、
  ストア障害503、別Origin 403、未認証・改竄・重複Cookie・失効済み401、
  sid束縛CSRF（`x-origin-csrf`）欠落・不一致・他セッション用403、
  初回認証から15分超過は401 `OWNER_AUTH_REAUTH_REQUIRED`。
- テスト: `src/server/ownerSensitiveGate.test.ts` 10件（既定OFF不介入と
  既存503維持、スイッチ類似値6種のOFF固定、前提不足503、メモリストア503、
  別Origin・未認証・改竄・重複、失効・ストア障害、CSRF 3種、
  再認証16分拒否・14分通過、両発行口の正常通過、非対象経路の不変）。
- ONにする前提（未了）: 実DBマイグレーション適用と共有ストア実測、
  クライアントが status 応答の csrfToken を `x-origin-csrf` で送る配線
  （現行の browser-approval 呼び出し2箇所は未送信）、Previewでの
  本番同等検査、外部再検査。前提が揃うまで必須化ONにしない。
- 未確認のまま: 実DB往復、実機、モバイル幅、外部合格。

## 最終head再検証と外部指摘修正（2026-12-26）

外部再検査 8.5/10（前回 8.9/10、-0.4、不合格）の指摘への修正。
合格とは言わない。マージ・公開・必須化ON・実DB適用はしていない。

- SHA区別（混在の解消）: Preview実測(c)〜(e)は `d9db36f5`、フレーク修正は
  `28803a7f`、固定時計化は `d330d222`、証拠整備は `54a83aa4`、
  S3/S4影配線追加は `cd4f6c1c`。各実績はその時点のheadに対するもので、
  最終headの実績として読み替えない。最終headのCI・テストはpush後に
  check-runsで再取得し、内訳（success/skipped/neutral、skipped・neutralは
  成功に数えない）をPRへ記録する。
- クライアントCSRF配線: browser-approval呼び出し2箇所
  （`AgentWorkspaceView.tsx`・`AgentTaskBoard.tsx`）が
  `GET /api/owner/session/status` の csrfToken を `x-origin-csrf` で送る
  配線を追加した（`src/security/ownerCsrfClient.ts`、保存なし）。
  認証無効・未認証時はヘッダなしで従来どおり送り、必須化ON時は
  サーバーが401/403でfail-closedに拒否する。
- 実DB未適用の明記: マイグレーションは未適用で、共有ストア・複数
  インスタンス間の失効共有・試行カウンタ・DB障害時503は未実証。
  既定OFF影配線のままで、本番有効化・認証必須化はしていない。
- 未確認のまま: 実DB適用と統合・複数インスタンス試験、実機・モバイル幅、
  外部合格。

## 外部再検査8.9/10への指摘修正（2026-12-27）

外部再検査 8.9/10（前回 8.5/10、+0.4、合格まであと0.1点、不合格。
要件適合9.3・CI運用9.3は合格水準、実装正確性8.8・セキュリティ8.7・
テスト安定性8.8・証拠文書8.6は未達）の指摘への修正。
合格とは言わない。マージ・公開・必須化ON・実DB適用はしていない。

- 対象headとCI確定記録: 再検査対象は `98ff1dfd`
  （`98ff1dfd9171b1b71482f5af275dd7f3ab042f71`）。check-runs 17件完了・
  failure 0（success 14／skipped 2／neutral 1、skipped・neutralは成功に
  数えない）、CodeQL success・新規アラートなし。CI failure 4件の真因は
  テスト期待コードの陳腐化1件（越境Origin遮断コード）で、遮断自体は
  正しく動作していた。1行修正で解消し、判定は緩めていない。
- interop session CSRFクライアント接続: ORIGIN origin上のページから
  発行する接続点 `requestInteropSession()`（`src/security/ownerCsrfClient.ts`）
  を追加。status応答の csrfToken を `x-origin-csrf` で送り、保存なし、
  credentials same-origin。認証無効・未認証時はヘッダなしで送り、
  サーバーの既存503／401・403 fail-closedに委ねる。現時点でORIGIN画面に
  interop発行の呼び出し元UIは無く（発行はSOLA連携開始時のORIGINページ
  経由が設計）、接続点とテストで配線を固定した。欠落・不一致・別sid時の
  拒否はサーバー側ゲートテストで固定済み。
- AgentTaskBoard CSRFテスト: browser-approval送信時に
  `x-origin-csrf` ヘッダ値が status 応答のトークンと一致することを
  コンポーネントテストで固定（AgentWorkspaceView側は既存）。
- レート制限の共有可否の明文化: S3/S4発行口の `express-rate-limit`
  ガード（60回/分）はプロセス内であり、複数インスタンス間では共有
  されない。ログイン試行カウンタ（IP別5回/分＋全体10回/分）は共有
  ストア（Postgres）へ移行済みだが、実DB未適用のため現行はプロセス内
  フォールバックで、共有は未実証。必須化ONの前提に実DB適用と
  複数インスタンス実測を含める（未了の間ONにしない）。
- 実DB未適用の明記（再掲）: マイグレーション未適用。共有ストア・
  複数インスタンス間の失効共有・DB障害時503・試行カウンタ原子性は
  未実証。既定OFF影配線のままで、本番有効化・認証必須化はしていない。
- 未確認のまま: 実DB適用と統合・複数インスタンス試験、interop発行UIの
  実画面往復、実機・モバイル幅、外部合格。

- 8.9指摘修正のpush headは `9132572e`（親 `98ff1dfd`）。CI内訳はPRへ記録する。

## 証拠整合性修正（2026-12-27、外部8.73/10暫定への対応）

外部再検査 8.73/10（別会話の暫定採点、4軸が9.0未満で不合格）のP0指摘
「証拠のSHA不整合」への修正。合格とは言わない。マージ・公開・必須化ON・
実DB適用はしていない。費用$0。

### SHA区別（各実績はそのheadに対するもの）

- `98ff1dfd9171b1b71482f5af275dd7f3ab042f71`: CI failure 4件解消の
  1行修正head。CI 17件完了・failure 0はこのheadの実績であり、
  後続headの実績として読み替えない（外部8.9/10の再検査対象）。
- `9132572e`: 8.9指摘修正（interop CSRF接続・AgentTaskBoard CSRFテスト・
  証拠文書）のコード修正push head（親 `98ff1dfd`）。
- `35f0c24cfc5ce93b2d7e50fa70de0750448c5572`: 証拠文書へ8.9修正headを
  記録したhead（親 `9132572e`）。下表のCI 17件はこのheadに対する
  check-runsの再取得結果である。
- 本節を追加する証拠整合性修正コミット自体のSHAとCIは、自己参照になる
  ため本書には書けない。push後の最終head・CI 17件内訳はPR本文の検証欄に
  現在head基準で記録し、第三者が再現できる形にする。

### head `35f0c24c` のcheck-runs 17件（再取得、failure 0）

内訳: 17件完了・failure 0（success 14／skipped 2／neutral 1。
skipped・neutralは成功に数えない）。全件の対象SHAは
`35f0c24cfc5ce93b2d7e50fa70de0750448c5572`。

| check名 | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269999/job/160887817058 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160887984999 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160887984853 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160887984954 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/160889391122 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160887984908 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160893385282 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/160888013613 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269969/job/160887817078 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160887984629 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269948/job/160887816970 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160893386637 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160888082313 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269981/job/160888082308 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269942/job/160887817472 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269942/job/160887817572 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52034269942/job/160887817244 |

### 未確認のまま（変更なし）

- 実DBマイグレーション未適用。共有ストア・複数インスタンス間の失効共有・
  DB障害時503・ログイン試行カウンタ原子性は未実証。
- interop発行UIの実画面往復、本番環境変数の既定OFF実値、実機・
  モバイル幅、外部合格。
- 既定OFF影配線のままで、本番有効化・認証必須化はしていない。

## 8.73指摘修正（2026-12-27、外部再検査8.73/10不合格への対応）

- 共有ストア必須条件の強制: 認証ON時はPostgres共有ストア必須とし、
  DB未構成・プロセス内ストアではlogin/logout/statusとも503
  （`OWNER_AUTH_STORE_UNAVAILABLE`）。必須スイッチの有無に依存しない。
  テストで「DB未構成で認証ON→503」「メモリストア注入→503」を固定。
- 試行テーブル蓄積対策: `hitLoginAttempt` で期限切れ試行行だけを
  上限500件で掃除してから原子カウントする。失効情報は期限前に
  削除しない現行仕様は維持。掃除失敗は503（fail-closed）。
- 本節追加前のhead: `cd34ab05833c62049910dab5c239679d5c566b02`
  （check-runs取得: 2026-12-27 15:47 JST、対象SHA一致確認済み）。
  本節とコード修正を含む新headのSHA・CIは自己参照のためPR本文へ記録する。
- 実DBマイグレーションは未適用のまま。複数インスタンス実測・DB障害時
  503実証・外部合格は未確認。既定OFF影配線で必須化ONはしていない。

### head `cd34ab05` のcheck-runs 17件（failure 0）

内訳: 17件完了・failure 0（success 14／skipped 2／neutral 1。
skipped・neutralは成功に数えない）。

| check名 | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090991/job/160986753594 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986753987 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986753868 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986753608 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/160988126388 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986753890 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160992066362 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/160986859681 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090914/job/160986753216 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986753958 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090904/job/160986753363 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160992066406 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986822081 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090923/job/160986822056 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090898/job/160986753786 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090898/job/160986753485 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52065090898/job/160986753775 |

## 8.20/10（代替軸）指摘修正（2026-12-27）

外部再検査は総合8.20/10（代替6軸、前回8.73から-0.53）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。

- 未適用防止ゲート: 共有ストアに `verifySchema()` を追加し、実DBで
  2テーブル（origin_owner_revoked_sessions /
  origin_owner_login_attempts）の存在とRLS有効（relrowsecurity）を
  確認する。認証ONのlogin/logout/statusと必須化ONの重要API発行口は、
  未適用・確認不能なら503 `OWNER_AUTH_SCHEMA_NOT_APPLIED` で自動停止する。
  開示だけに頼らず、未適用のまま有効化できない。成功確認は60秒
  キャッシュし、失敗は毎回再確認する（適用直後に復旧できる）。
- 非干渉試験: 認証OFFではストアのスキーマ確認自体を呼ばないことを
  テスト固定（例外を投げるストアでも503 OWNER_AUTH_DISABLEDのまま）。
  必須化OFFで既存経路が不変なことは既存ゲートテストで固定済み。
- ローカル対象テスト32/32合格（ownerSessionRouter 16／
  ownerSensitiveGate 11／ownerSessionSharedStore 4／
  vercelModuleResolution 1）、tsc --noEmit exit 0。
- 本節追加前のhead: `f7b83770ccfc6b12bf2530a2afb13ddbec5db32c`。
  本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DBマイグレーション適用、実DB統合試験（複数
  インスタンス失効・DB障害時503・同時試行429）、Preview運用・
  ロールバック実測、実機・モバイル幅、外部合格。

## 8.80/10 指摘修正（2026-12-27）

外部再検査は総合8.80/10（前回8.20から+0.60、意図9.5のみ到達）で
不合格。実DB未適用が最重要開示であり、本節の修正でも実DB適用・
必須化ON・マージ・本番公開はしていない。費用$0。

- スキーマ検証強化: `verifySchema()` は2テーブル存在＋RLS有効に加え、
  必須カラム名・型6件、主キー2件、CHECK制約3件、期限インデックス、
  service_roleと接続ユーザーの select/insert/update/delete 権限まで
  実DBで検証し、いずれか欠ければ503。成功60秒キャッシュは廃止し、
  RLS無効化・権限剥奪は次の確認で即座に検知する。
- 実Postgres統合テスト: `scripts/owner-auth-postgres.integration.ts`
  を追加し、CIの postgres-concurrency（PostgreSQL 16/18、使い捨て
  ループバックDBのみ、本番資格情報不使用）で実行する。未適用→
  verifySchema false、マイグレーション適用後→true、別プール間の
  失効共有、同時ログイン試行12件中上限10件のみ通過、RLS無効化・
  service_role権限剥奪→false、到達不能DB→false＋503相当の例外、
  を固定する。これはCI使い捨てDBでの統合試験であり、実DB
  （本番）適用・実DB統合試験完了を意味しない。
- ローカル対象テスト32/32合格（ownerSessionRouter 16／
  ownerSensitiveGate 11／ownerSessionSharedStore 4／
  vercelModuleResolution 1）。
- 本節追加前のhead: `4a70e9f028d3fe08483af8c9452f2c16b67db917`。
  本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、実機・モバイル幅、外部合格。

## 8.73/10 指摘修正（2026-12-27）

外部再検査は総合8.73/10（前回8.80から-0.07、意図9.5・正確性9.0・
安全性9.2到達、完全性8.7・検証7.8・運用8.2未達）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。

- 証拠固定: 本節追加前のhead
  `c152803c9e57116517d1cac55a51f1cfd60f0cb5` のcheck-runsを
  2026-12-27 20:17 JSTに再取得した。同headには初回実行と再実行の
  計32件が紐付く。名称ごとの最新17件は success 14／skipped 2／
  neutral 1／failure 0（skipped・neutralは成功に数えない）。
  postgres-concurrency (18) は初回failure→再実行successで、
  同一head・同一コードのためフレークと判断した。下表は最新17件。
  過去headのCI実績を本head・後続headへ転用しない。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664207/job/161090995786 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161090996004 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161090996338 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161090996068 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161086860554 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161090996098 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161096820848 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161085634316 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664237/job/161090995843 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161090995817 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664233/job/161090996164 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161096821636 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161091156266 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097664164/job/161091156180 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097665076/job/161091001074 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097665076/job/161091001112 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52097665076/job/161091000872 |

- スキーマ実定義検証: `verifySchema()` に、必須6カラムのNOT NULL、
  デフォルト（created_at now()／attempt_count 1）、
  `pg_get_constraintdef()` による主キー構成
  （sid_hash）／（key_hash, window_start）とCHECK3件の中身
  （64桁16進形式・attempt_count >= 1）、
  `pg_get_indexdef()` による期限インデックス実定義
  （btree (expires_at)・有効・非unique・部分条件なし）、
  RLSポリシー0件（想定外許可ポリシーの不存在）、
  PUBLIC／anon／authenticatedへの権限付与なし（aclexplode）を追加。
  同名でも中身が違うスキーマは503で自動停止する。
- 統合テスト追加: CI使い捨てPostgresで、許可ポリシー追加・
  NOT NULL剥がし・同名インデックス定義改変・同名CHECK中身改変・
  PUBLIC権限付与の各改変で verifySchema false、復旧で true を固定。
  これはCI使い捨てDBでの試験であり、実DB適用を意味しない。
- ローカル対象テスト32/32合格（ownerSessionRouter 16／
  ownerSensitiveGate 11／ownerSessionSharedStore 4／
  vercelModuleResolution 1）、tsc --noEmit exit 0。
- 本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、実機・モバイル幅、外部合格。

## 8.92/10 指摘修正（2026-12-27）

外部再検査は総合8.92/10（前回8.73から+0.19、意図9.5・安全性9.0到達、
正確性8.9・完全性8.8・検証8.9・運用8.4未達）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。合格とは言わない。

- 証拠固定: 本節追加前のhead
  `a5238bff1d680a3ab4a7a0b06b2d0a4c39cca3c7` のcheck-runs 17件を
  2026-12-27 20:46 JST頃に再取得した。success 14／skipped 2／
  neutral 1／failure 0（skipped・neutralは成功に数えない）。
  過去headのCI実績を本head・後続headへ転用しない。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662506/job/161100597401 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100597853 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100598007 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100598040 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161101857092 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100597602 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161106394316 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161100718822 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662477/job/161100597209 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100597827 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662483/job/161100597165 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161106394583 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100721422 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662479/job/161100721379 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662496/job/161100598062 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662496/job/161100597726 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52100662496/job/161100597889 |

- P0 部分一致廃止: `verifySchema()` のCHECK定義・デフォルト・
  期限インデックス定義を部分一致（like）から完全一致へ変更。
  CHECKは `CHECK ((sid_hash ~ '^[0-9a-f]{64}$'::text))` 等の正規化済み
  表現と完全一致、デフォルトは `now()`／`1` と完全一致、
  インデックスは `pg_get_indexdef()` の全文と完全一致。
  あわせて総カラム数6・デフォルト付きカラム数2・CHECK総数3を固定し、
  余分なカラム／デフォルト／制約の追加も通さない。
- P0 非スーパーユーザー権限試験: CI使い捨てPostgresで
  非スーパーユーザー（nosuperuser／nocreatedb／nocreaterole、
  RLSポリシー0件のため service_role 相当の bypassrls のみ、
  必要CRUDのみ付与）の接続で verifySchema true・失効／試行の
  実CRUD成功、CRUD剥奪で false、復旧で true を固定。
  これはCI使い捨てDBでの試験であり、実DB適用・本番接続ユーザー
  権限の実証を意味しない。
- 統合テスト追加: CHECK弱体化（OR true）・デフォルト改変
  （DEFAULT 10）の各改変で verifySchema false、復旧で true を固定。
- 本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、interop発行UIの実画面往復、実機・モバイル幅、外部合格。

## 8.75/10 指摘修正（2026-12-27）

外部再検査は総合8.75/10（前回8.92から-0.17、意図9.5到達、
正確性8.8・安全性8.8・完全性8.7・検証8.9・運用7.8未達）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。合格とは言わない。

- 証拠固定: 本節追加前のhead
  `fcb429089ab09061d6e28512ada6d4812adf6b70` のcheck-runs 17件を
  2026-12-27 21:43 JST頃に再取得した。success 14／skipped 2／
  neutral 1／failure 0（skipped・neutralは成功に数えない）。
  過去headのCI実績を本head・後続headへ転用しない。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818503/job/161110715858 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110716274 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110716264 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110716175 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161112122247 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110715913 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161115507850 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161110858209 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818481/job/161110715678 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110716308 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818473/job/161110715806 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161115507940 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110807385 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818470/job/161110807450 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818461/job/161110715899 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818461/job/161110716038 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52103818461/job/161110716050 |

- P1 BYPASSRLS必須条件化: `verifySchema()` に接続ユーザー
  （current_user）自身の `rolbypassrls`（または常時迂回する
  スーパーユーザー）を必須条件として追加。RLS有効・ポリシー0件では
  迂回権限の無い接続ユーザーはCRUD権限があっても失効行をSELECT
  できず0件となり、失効済みセッションを未失効と誤認するため、
  その接続条件では503で自動停止する。属性はロール継承では付与
  されないため current_user 自身を検査する。
- P1 想定外定義の検出: 完全一致の範囲を閉じ、インデックス総数3
  （主キー2＋期限1）、制約総数5（主キー2＋CHECK3、UNIQUE/FK等の
  追加を通さない。PostgreSQL 18で pg_constraint に載る NOT NULL
  制約 contype 'n' は除いて数え、'n' は0件または必須6カラム分の
  6件だけを許す）、利用者トリガー0・ルール0、権限付与先は
  所有者・service_role・接続ユーザー自身のみ（列単位の付与も0）を
  追加検証する。
- 統合テスト追加: CI使い捨てPostgresで、BYPASSRLSなし接続ユーザーは
  CRUD付与済みでも verifySchema false、BYPASSRLS付与で true、
  剥奪で再び false を固定。想定外インデックス・UNIQUE制約・
  他ロールへの権限付与・トリガーの各追加で false、復旧で true を
  固定。これはCI使い捨てDBでの試験であり、実DB適用・本番接続
  ユーザー権限の実証を意味しない。
- 本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、interop発行UIの実画面往復、実機・モバイル幅、外部合格。

## 8.85/10 指摘修正（2026-12-28）

外部再検査は総合8.85/10（前回8.75から+0.10、意図9.5・検証9.0到達、
正確性8.9・安全性8.9・完全性8.8・運用8.0未達）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。合格とは言わない。

- 証拠固定: 本節追加前のhead
  `7106df1f52f403185a6e47479900d24a69292dd0` のcheck-runsを
  2026-12-28 10:24 JST以降に再取得した。最新17種類は
  success 14／skipped 2／neutral 1／failure 0
  （skipped・neutralは成功に数えない）。生履歴には過去の
  isolated-session failure等が含まれ、最新17種類と区別する。
  過去headのCI実績を本head・後続headへ転用しない。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613767/job/161151580415 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151580975 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151580922 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151580932 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161144594747 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151580536 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161156986645 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161142989855 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613693/job/161151580488 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151580893 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613739/job/161151580886 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161156987212 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151681132 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116613677/job/161151681024 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116614961/job/161151585425 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116614961/job/161151585332 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52116614961/job/161151585065 |

- P1 GRANT OPTION検査（案A）: `verifySchema()` に
  `aclexplode(c.relacl)` の `is_grantable` 検査を追加し、
  非所有者への WITH GRANT OPTION を拒否する。検査時点の付与先が
  想定どおりでも再付与できれば検査後に anon 等へ広げられ、
  付与先ホワイトリストの保証が崩れるため。所有者は本来すべての
  権限を再付与できるため免除する（relacl実体化時の誤検出防止）。
  列単位の grant option は既存の attacl 件数0検査で閉じている。
- 案B（同時実施）: 非所有者の権限種別を CRUD のみに完全一致させ、
  TRUNCATE/REFERENCES/TRIGGER/MAINTAIN 等の余分を通さない。
  MAINTAIN は PostgreSQL 17+ の権限だがホワイトリスト方式のため
  16/18 どちらでも同じ述語で閉じる。案C（所有者ロールへの
  メンバーシップ拒否）は実DBロール構成確認とセットで判断するため
  今回は入れていない。
- 統合テスト追加: CI使い捨てPostgresで、service_role への
  grant option（T1）・接続ロール自身への grant option（T2）・
  TRUNCATE付与（T3）・列単位 grant option（T5）の各改変で
  verifySchema false、復旧で true を固定。所有者自身への付与
  実体化（T4）は true のままであることを固定。これはCI使い捨て
  DBでの試験であり、実DB適用・本番接続ユーザー権限の実証を
  意味しない。Supabase既定で service_role に grant option が
  付いている可能性があるため、実DB適用前に relacl／
  pg_default_acl の読み取り確認が必要（未実施）。
- 本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、interop発行UIの実画面往復、実機・モバイル幅、外部合格。

## 8.95/10 指摘修正（2026-12-28）

外部再検査は総合8.95/10（前回8.85から+0.10、意図9.5・正確性9.0・
検証9.2到達、安全性8.9・完全性8.8・運用8.3未達）で不合格。
実DB未適用が最重要開示であり、本節の修正でも実DB適用・必須化ON・
マージ・本番公開はしていない。費用$0。合格とは言わない。

- 証拠固定: 本節追加前のhead
  `124f62cc50af0bdbb3aed3cc22bee9837bb64409` のcheck-runsを
  2026-12-28 10:57 JST以降に再取得した。17件完了・
  success 14／skipped 2／neutral 1／failure 0
  （skipped・neutralは成功に数えない）。過去headのCI実績を
  本head・後続headへ転用しない。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683504/job/161427913837 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161427915249 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161427915417 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161427915333 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161428035887 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161428035936 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161429601970 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161427914821 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161433453408 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683543/job/161427915089 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683543/job/161427914773 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683543/job/161427915235 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161428056195 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683524/job/161427914066 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161427915225 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52202683591/job/161433452390 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52202683838/job/161427914797 |

- P0 ロールメンバーシップ検査: `verifySchema()` に
  `pg_auth_members` の再帰検査を追加した。接続ユーザーの所属先は
  間接所属も含め service_role のみを許可し、service_role 自身の
  所属先は一切許可しない。許可した所属でも ADMIN OPTION 付きは
  再付与できるため通さない。逆方向として、service_role／接続
  ユーザーへ想定外ロールが所属している場合（anon が SET ROLE で
  失効レジストリを読み書きできる等）も間接所属まで含め拒否する。
  逆方向の免除は接続ユーザー自身、スーパーユーザー、テーブル
  所有者（元々支配できるため所属で増える権限がない）、および
  authenticator（Supabase の PostgREST ログインロールで設計上
  service_role へ SET ROLE できる。ADMIN OPTION 付きは免除しない）
  のみ。スーパーユーザーの暗黙の全所属には依存せず実レコード
  だけを見る。実DBで接続ユーザーが anon/authenticated 等へ
  所属している構成では false になり503で停止するため、実DB適用
  前に所属が service_role のみの専用接続ロールを用意し、実接続
  ユーザーの所属・authenticator の ADMIN OPTION 有無を読み取り
  確認する必要がある（未実施）。
- 統合テスト追加: CI使い捨てPostgresで、最小権限の接続ロール
  （所属なし）が通ること、想定外ロールへの直接所属（M1）、
  service_role 経由の間接所属（M2）、service_role 所属のみは
  通ること（M3）、anon の service_role 所属（M4）、anon の接続
  ユーザー所属（M5）、ADMIN OPTION 付き所属（M6）、
  authenticator 所属の免除と ADMIN OPTION 時の拒否（M7）を、
  改変で false・復旧で true の形で固定した。これはCI使い捨てDB
  での試験であり、実DB適用・本番接続ユーザー権限の実証を
  意味しない。
- 本修正を含む新headのSHA・CI 17件内訳は自己参照のためPR本文へ
  最終head基準で記録する。
- 未確認のまま: 実DBマイグレーション適用、実DBでの複数インスタンス
  失効・DB障害時503実証、Preview運用・ロールバック実測、本番既定
  OFF実値、interop発行UIの実画面往復、実機・モバイル幅、外部合格。

## 8.98指摘対応（2026-12-28、CI証拠確定）

外部再検査8.98/10（不合格、合格まであと0.02点）を受け、コードは
変更せず、CI証拠の確定と固定だけを行った。実DB適用・マージ・
本番公開・認証ONはしていない。費用$0。合格とは言わない。

- 対象head `75e5b3749f488ee5d49708ef7b226c21691af3ba`
  （8.95指摘修正、ロールメンバーシップ検査）のcheck-runsを
  2026-12-28 12:50 JST以降に全件（perPage=100）再取得した。
- 生履歴は77件（success 61／skipped 10／neutral 1／failure 5）。
  failure 5件はすべて過去実行のもので、同一headの再実行で
  同名checkがsuccessに回復している（isolated-session 2件、
  postgres-concurrency (16) 1件、build-and-test (22.x) 1件、
  Verify Quality & Code Guidelines 1件）。生履歴のfailureを
  現在の失敗と読まないこと。逆に、再実行で回復した事実をもって
  過去failureが無かったことにもしない。
- check名ごとの最新17種類は完了17件・failure 0
  （success 14／skipped 2／neutral 1。skipped・neutralは
  成功に数えない）。内訳は下表のとおりで、各行の実行URLが
  そのcheck名の最新実行である。CodeQLとScorecardは再実行対象に
  含まれず、初回実行が最新である（URLのrun番号が他より小さい
  のはそのためで、別headの実績ではない。全行ともhead
  `75e5b374` に対するcheck-runである）。

| check | 結果 | 実行URL |
|---|---|---|
| Analyze (javascript-typescript) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020064/job/161473903933 |
| Artifact isolation (chromium) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161473904905 |
| Artifact isolation (firefox) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161473905069 |
| Artifact isolation (webkit) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161473904881 |
| build-and-test (22.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161474006723 |
| build-and-test (24.x) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161474006866 |
| CodeQL | success | https://github.com/nori72ny/myAIspecials/runs/161445443590 |
| Dependency Review | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161473904885 |
| Generate CHANGELOG & GitHub Release | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161479468970 |
| isolated-session | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020206/job/161473904848 |
| postgres-concurrency (16) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020206/job/161473904563 |
| postgres-concurrency (18) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020206/job/161473904772 |
| Scorecard | neutral | https://github.com/nori72ny/myAIspecials/runs/161443816568 |
| Scorecard Analysis | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020015/job/161473903538 |
| Secret scanning (Gitleaks) | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161473904523 |
| Verify main SHA in Vercel production | skipped | https://github.com/nori72ny/myAIspecials/actions/runs/52217020144/job/161479468231 |
| Verify Quality & Code Guidelines | success | https://github.com/nori72ny/myAIspecials/actions/runs/52217020023/job/161473903817 |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DBマイグレーション適用（最重要・未適用）、
  実DBでの複数インスタンス失効・DB障害時503実証、Preview運用・
  ロールバック実測、本番既定OFF実値、interop発行UIの実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上）。

## 9.03指摘対応（2026-12-28、CI証拠の現在head固定）

外部再検査9.03/10（不合格。意図9.5・正確性9.3・安全性9.2・
完全性9.0・検証8.9・運用8.3、重大0件）を受け、コードは変更せず、
証拠文書に固定されたCIが親head対象である指摘（M-01）に対応し、
現在head分のCI証拠を直接固定した。実DB適用・マージ・本番公開・
認証ONはしていない。費用$0。合格とは言わない。

- 対象head `79361649d07621af477437f41360efdee8b3bdaf`
  （8.98指摘対応、証拠文書固定のみ、コード変更なし）の
  check-runsを2026-12-28 15:33 JST以降に全件（per_page=100）
  再取得した。全行ともhead `79361649` に対するcheck-runである。
- 生履歴は47件。failure 2件は過去実行のもので、同一headの
  再実行で同名checkがsuccessに回復している
  （postgres-concurrency (16)
  https://github.com/nori72ny/myAIspecials/actions/runs/52223638053/job/161495104591 、
  postgres-concurrency (18)
  https://github.com/nori72ny/myAIspecials/actions/runs/52228951319/job/161512073243 ）。
  生履歴のfailureを現在の失敗と読まないこと。逆に、再実行で
  回復した事実をもって過去failureが無かったことにもしない。
- check名ごとの最新17種類は完了17件・failure 0
  （success 14／skipped 2／neutral 1。skipped・neutralは
  成功に数えない）。内訳は下表のとおりで、各行の実行URLが
  そのcheck名の最新実行である。CodeQLとScorecardは再実行対象に
  含まれず、初回実行が最新である（別headの実績ではない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T05:29:31Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481012/job/161520096192 |
| Artifact isolation (chromium) | success | 2026-12-28T05:26:45Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520095365 |
| Artifact isolation (firefox) | success | 2026-12-28T05:26:56Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520095872 |
| Artifact isolation (webkit) | success | 2026-12-28T05:27:48Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520095686 |
| build-and-test (22.x) | success | 2026-12-28T05:38:09Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520227938 |
| build-and-test (24.x) | success | 2026-12-28T05:38:18Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520227911 |
| CodeQL | success | 2026-12-28T04:26:51Z | https://github.com/nori72ny/myAIspecials/runs/161496889666 |
| Dependency Review | success | 2026-12-28T05:26:08Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520095803 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T05:38:18Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161525240987 |
| isolated-session | success | 2026-12-28T05:33:17Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481006/job/161520095250 |
| postgres-concurrency (16) | success | 2026-12-28T05:26:31Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481006/job/161520095477 |
| postgres-concurrency (18) | success | 2026-12-28T05:26:36Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481006/job/161520095630 |
| Scorecard | neutral | 2026-12-28T04:22:36Z | https://github.com/nori72ny/myAIspecials/runs/161495225638 |
| Scorecard Analysis | success | 2026-12-28T05:26:34Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481193/job/161520095721 |
| Secret scanning (Gitleaks) | success | 2026-12-28T05:26:16Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161520095747 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T05:38:18Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231480993/job/161525241310 |
| Verify Quality & Code Guidelines | success | 2026-12-28T05:34:51Z | https://github.com/nori72ny/myAIspecials/actions/runs/52231481011/job/161520094822 |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DBマイグレーション適用（最重要・未適用）、
  実DBでの複数インスタンス失効・DB障害時503実証、Preview運用・
  ロールバック実測、本番既定OFF実値、interop発行UIの実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上・重大0）。

## 9.05指摘対応（2026-12-28、実DBアクセス権確認の準備）

外部再検査9.05/10（不合格。運用8.3のみ9.0未達）を受け、
コードは変更せず、実DBマイグレーション適用の前提である
アクセス権確認を「適用しない読み取り確認」として手順化し、
証拠の記録形式を固定した。本節は準備であり、実DBへの接続・
読み取り確認自体は未実施である。実DB適用・マージ・本番公開・
認証ONはしていない。費用$0。合格とは言わない。

### 現在headのCI証拠

- 対象head `ecfd3a1dbfa09e4fa955ab9d774e0d0e77a7ff21`
  （9.03指摘対応、証拠文書固定のみ、コード変更なし）の
  check-runsを2026-12-28 16:01 JST以降に全件再取得した。
  全17件がこのheadに対するもので、生履歴と最新実行の
  区別は不要（再実行による重複なし）。
- 完了17件・failure 0（success 14／skipped 2／neutral 1。
  skipped・neutralは成功に数えない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T06:39:43Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666244/job/161549147806 |
| Artifact isolation (chromium) | success | 2026-12-28T06:37:17Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549148617 |
| Artifact isolation (firefox) | success | 2026-12-28T06:36:49Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549148602 |
| Artifact isolation (webkit) | success | 2026-12-28T06:37:08Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549148648 |
| build-and-test (22.x) | success | 2026-12-28T06:49:27Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549311849 |
| build-and-test (24.x) | success | 2026-12-28T06:50:29Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549311920 |
| CodeQL | success | 2026-12-28T06:39:35Z | https://github.com/nori72ny/myAIspecials/runs/161550836189 |
| Dependency Review | success | 2026-12-28T06:35:52Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549148677 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T06:50:29Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161555656235 |
| isolated-session | success | 2026-12-28T06:46:23Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666233/job/161549148507 |
| postgres-concurrency (16) | success | 2026-12-28T06:36:21Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666233/job/161549148529 |
| postgres-concurrency (18) | success | 2026-12-28T06:36:24Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666233/job/161549148076 |
| Scorecard | neutral | 2026-12-28T06:36:03Z | https://github.com/nori72ny/myAIspecials/runs/161549299102 |
| Scorecard Analysis | success | 2026-12-28T06:36:08Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666234/job/161549147951 |
| Secret scanning (Gitleaks) | success | 2026-12-28T06:36:02Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161549148204 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T06:50:29Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666266/job/161555656076 |
| Verify Quality & Code Guidelines | success | 2026-12-28T06:42:55Z | https://github.com/nori72ny/myAIspecials/actions/runs/52240666258/job/161549148252 |

### 実DBアクセス権の読み取り確認手順（未実施・適用しない）

前提と停止条件:

1. 対象は記録済みのSupabaseプロジェクト（プロジェクト名と
   内部記録の参照値が一致するもの）のみ。組織・プロジェクトが
   一致しない、アクセスできない、別プロジェクトが見える場合は
   その場で停止し、推測で別対象へ進まない。保存済みログインの
   再試行やパスワード再設定はこの確認に含めない。
2. 確認は読み取りのみ。マイグレーションSQL、INSERT/UPDATE/
   DELETE、GRANT/REVOKE、ロール作成・変更、環境変数の追加・
   変更は一切行わない。合成ハッシュの往復試験は書き込みのため
   適用後の別承認工程とする。
3. 接続文字列・パスワード・APIキー等の秘密値は表示・記録・
   報告しない。記録するのは対象プロジェクト名、確認日時、
   実行者ロール名（current_user / session_user）、各項目の
   ○×と、秘密を含まないカタログ値（ロール名・属性・所属・
   権限種別・is_grantable・テーブル有無）のみ。
4. Supabase SQL Editorの実行ロールはアプリの接続ユーザーと
   同一とは限らない。アプリが使う接続ユーザーは、環境変数の
   「名前と存在」だけから特定し（値は読まない）、そのロールに
   ついて下記を確認する。特定できない場合は未確認として残し、
   SQL Editorロールの結果で代替しない。

読み取りクエリは1つの読み取り専用トランザクションで実行し、
最後に必ずロールバックする（SELECTのみでも形を固定する）:

```sql
begin transaction read only;
select current_database(), current_user, session_user,
       current_setting('server_version');
-- 対象2テーブルの有無・所有者・RLS（未適用なら0行が期待値）
select c.relname, pg_get_userbyid(c.relowner) as owner,
       c.relrowsecurity, c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('origin_owner_revoked_sessions',
                    'origin_owner_login_attempts');
-- 関連ロールの属性（アプリ接続ユーザー名は実名に置換）
select rolname, rolsuper, rolbypassrls, rolinherit,
       rolcanlogin, rolcreaterole, rolcreatedb
from pg_roles
where rolname in ('service_role', 'anon', 'authenticated',
                  'authenticator', '<アプリ接続ユーザー>');
-- 所属の両方向（間接所属は再帰で別途辿る。まず直接所属を全件）
select member.rolname as member, target.rolname as member_of,
       m.admin_option, m.inherit_option, m.set_option
from pg_auth_members m
join pg_roles member on member.oid = m.member
join pg_roles target on target.oid = m.roleid
where member.rolname in ('service_role', '<アプリ接続ユーザー>')
   or target.rolname in ('service_role', '<アプリ接続ユーザー>');
-- 既定ACL（適用時に想定外の権限・GRANT OPTIONが付かないか）
select pg_get_userbyid(d.defaclrole) as creator,
       n.nspname as schema, d.defaclobjtype, d.defaclacl
from pg_default_acl d
left join pg_namespace n on n.oid = d.defaclnamespace
where d.defaclobjtype = 'r'
  and (n.nspname = 'public' or n.nspname is null);
-- マイグレーション履歴テーブルの有無（存在する場合のみ履歴を読む）
select to_regclass('supabase_migrations.schema_migrations');
rollback;
```

判定基準（1つでも外れたら適用へ進まず、設計修正を先に行う）:

- 対象2テーブルが存在しないこと（存在する場合は適用済みか
  別経路で作られたものかを確認するまで適用しない）。
  マイグレーション履歴に `20261225200000` が無いこと
  （履歴テーブル自体が無い場合はその旨を記録し、テーブル
  有無を主証拠とする）。
- アプリ接続ユーザーは、所属先が間接所属も含め
  service_roleのみで、ADMIN OPTION付き所属が無く、
  rolbypassrls（またはrolsuper）を持つこと。満たさない場合は
  所属がservice_roleのみの専用接続ロールを用意する設計を
  先に確定する（ロール作成自体は別承認）。
- service_roleの所属先が無く、service_role／アプリ接続
  ユーザーへ想定外ロールが所属していないこと。authenticatorの
  所属はADMIN OPTIONなしの場合のみ許容し、有無を記録する。
- 既定ACLにより、新規テーブルへanon/authenticated/PUBLICへの
  権限や、非所有者へのWITH GRANT OPTION・CRUD以外の権限種別が
  自動付与されないこと。付与される場合は、マイグレーション側で
  明示的に剥がす文の追加要否を適用前に判断する
  （verifySchema()はそれらを検知して503で停止するため、
  適用しても認証は有効化されないが、運用上は先に潰す）。

証拠の記録形式（実施時にこの表を埋めて本節へ追記する。
秘密値・接続文字列・プロジェクト参照値は書かない）:

| 項目 | 結果 | 根拠（カタログ値） |
|---|---|---|
| 対象プロジェクト一致・アクセス可否 | 未実施 | |
| 確認日時・実行ロール（current_user） | 未実施 | |
| 対象2テーブル有無 | 未実施 | |
| マイグレーション履歴 | 未実施 | |
| アプリ接続ユーザーの特定（変数名のみ） | 未実施 | |
| 接続ユーザーの属性・所属・ADMIN OPTION | 未実施 | |
| service_roleの所属・逆方向所属 | 未実施 | |
| authenticator所属とADMIN OPTION | 未実施 | |
| 既定ACL（public・テーブル） | 未実施 | |
| 判定（適用可否ではなく次工程の可否） | 未実施 | |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DBアクセス権の読み取り確認（本節は手順準備
  のみ）、実DBマイグレーション適用（最重要・未適用）、実DBでの
  複数インスタンス失効・DB障害時503実証、Preview運用・
  ロールバック実測、本番既定OFF実値、interop発行UIの実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上・重大0）。

## 9.07指摘対応（2026-12-28、実DB事前確認SQLの完成）

外部再検査9.07/10（不合格）を受け、9.05節の読み取り確認手順に
残っていた不足（接続ユーザーのプレースホルダが各クエリに散在、
間接所属の再帰が未記述、既定ACLが未展開、最終判定が目視依存）を
解消し、実行可能な読み取り専用SQLとして完成させた。
実体は `docs/OWNER_AUTH_REAL_DB_PRECHECK_2026-12-28.sql`。
本節・SQLとも準備であり、実DBへの接続・読み取り確認自体は
未実施である。実DB適用・マージ・本番公開・認証ONはしていない。
費用$0。合格とは言わない。

### 事前確認SQLの内容（M-01）

- 全体を `begin transaction read only` 〜 `rollback` で閉じ、
  SELECTと `set_config`（トランザクション内のみ）以外を実行しない。
  書き込み・GRANT/REVOKE・ロール変更・マイグレーション適用は含まない。
- アプリ接続ユーザー名は冒頭の `set_config('origin_auth.app_user', ...)`
  1か所だけを置換する。置換忘れ（'REPLACE_ME'）・存在しない
  ロール名は最終判定で false になる（fail-closed）。
- 確認項目: 実行文脈、対象2テーブルの有無・所有者・RLS、
  既存テーブルのACL展開（aclexplode）、マイグレーション履歴
  テーブルの有無（履歴自体は任意クエリAで別途読む）、関連ロールの
  属性、所属の直接レコード、接続ユーザー／service_role の所属先の
  再帰（経路と ADMIN OPTION の有無付き）、逆方向の所属の再帰、
  既定ACLの展開（PUBLIC/anon/authenticated への付与・非作成者への
  WITH GRANT OPTION・CRUD以外の権限種別を検知）、public スキーマ
  ACLの展開（PUBLIC/anon/authenticated の CREATE を検知）。
- 最終判定は1行のブール値9項目＋
  `overall_ready_for_apply_decision` で返す。メンバーシップ条件は
  verifySchema() と同条件（接続ユーザーの所属先は間接含め
  service_role のみ、service_role の所属先なし、経路内 ADMIN
  OPTION なし、逆方向は接続ユーザー自身・スーパーユーザー・
  authenticator（ADMIN OPTIONなし）のみ。テーブル所有者の免除は
  適用前は対象が無いため含めない）。
- overall が true でも「適用してよい」ではなく「適用判断へ
  進める」だけである。1つでも false なら適用へ進まず設計修正を
  先に行う。記録するのはロール名・属性・所属・権限種別・
  is_grantable・テーブル有無等のカタログ値のみで、秘密値は
  出力・記録しない。

### 現在headのCI証拠

- 対象head `b796022a718829ed6b305c5e5a43c1254d7ed535`
  （9.05指摘対応、証拠文書固定のみ、コード変更なし）の
  check-runsを2026-12-28に全件再取得した。生履歴32件
  （success 24／skipped 4／neutral 1／failure 1）。
  failure 1件は初回実行の postgres-concurrency (16)
  （2026-12-28T07:06:30Z完了、
  https://github.com/nori72ny/myAIspecials/actions/runs/52244870408/job/161562501593 ）
  で、同一headの再実行で success に回復した（文書のみの変更での
  不安定失敗）。check名ごとの最新17種類は完了17件・failure 0
  （success 14／skipped 2／neutral 1。skipped・neutralは
  成功に数えない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T07:25:37Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002126/job/161569262155 |
| Artifact isolation (chromium) | success | 2026-12-28T07:21:51Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569262495 |
| Artifact isolation (firefox) | success | 2026-12-28T07:22:03Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569262575 |
| Artifact isolation (webkit) | success | 2026-12-28T07:22:14Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569262465 |
| build-and-test (22.x) | success | 2026-12-28T07:34:22Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569402871 |
| build-and-test (24.x) | success | 2026-12-28T07:32:55Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569402921 |
| CodeQL | success | 2026-12-28T07:09:45Z | https://github.com/nori72ny/myAIspecials/runs/161564198984 |
| Dependency Review | success | 2026-12-28T07:21:08Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569262067 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T07:34:22Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161575440748 |
| isolated-session | success | 2026-12-28T07:29:40Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002059/job/161569262152 |
| postgres-concurrency (16) | success | 2026-12-28T07:21:32Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002059/job/161569262441 |
| postgres-concurrency (18) | success | 2026-12-28T07:21:39Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002059/job/161569262480 |
| Scorecard | neutral | 2026-12-28T07:06:26Z | https://github.com/nori72ny/myAIspecials/runs/161562723721 |
| Scorecard Analysis | success | 2026-12-28T07:21:22Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002165/job/161569264638 |
| Secret scanning (Gitleaks) | success | 2026-12-28T07:21:14Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161569262584 |
| Verify Quality & Code Guidelines | success | 2026-12-28T07:27:05Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002133/job/161569262227 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T07:34:22Z | https://github.com/nori72ny/myAIspecials/actions/runs/52247002060/job/161575440994 |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DB事前確認SQLの実DB実行（本節はSQL完成まで）、
  実DBマイグレーション適用（最重要・未適用）、実DBでの
  複数インスタンス失効・DB障害時503実証、Preview運用・
  ロールバック実測、本番既定OFF実値、interop発行UIの実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上・重大0）。

## 9.08指摘対応（2026-12-28、事前確認SQLの異常系固定）

外部再検査9.08/10（不合格）を受け、実DB事前確認SQL
（docs/OWNER_AUTH_REAL_DB_PRECHECK_2026-12-28.sql）の異常系を
修正し、CI使い捨てPostgresで固定した。実DBへの接続・読み取り
確認・マイグレーション適用は未実施。合格とは言わない。

- 予約ロール名（service_role／anon／authenticated／
  authenticator／空文字）の接続ユーザー指定を拒否し、
  ログイン不可ロールも拒否する（自明に通る判定の防止）。
- 同名ビュー・外部表・分割表等も名前衝突として数える
  （relkind不問）。
- 既定ACLの自動付与先を作成者・service_role・接続ユーザーに
  限定する（他ロールへの自動付与は適用後の付与先検査で落ちる）。
- ロール所属の再帰が深さ上限16で打ち切られた場合は判定を
  無効化する（深部の所属見落とし防止）。
- 履歴レコード有無は最終判定に含まれないことを
  migration_history_record_must_be_checked_separately 列で明示し、
  履歴テーブル存在時は任意クエリAの実施を適用判断の前提とする。
- statement_timeout／lock_timeout を設定し、読み取り確認が
  実DBを長時間占有しないようにした。
- 統合テスト P1〜P7 を追加（置換忘れ／正常最小構成／予約
  ロール指定／同名ビュー／既定ACL他ロール付与／ログイン不可）。
  未適用の使い捨てDBで最終判定1行を検証する。

### 親headのCI証拠

- 対象head `140e58515e784bc5b07a092f3e7ff9e4605713ab`
  （9.07指摘対応）のcheck-runs 17件を2026-12-28に再取得した。
  完了17件・failure 0（success 14／skipped 2／neutral 1。
  skipped・neutralは成功に数えない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T09:26:37Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174551/job/161628328432 |
| Artifact isolation (chromium) | success | 2026-12-28T09:22:48Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628329609 |
| Artifact isolation (firefox) | success | 2026-12-28T09:23:15Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628329412 |
| Artifact isolation (webkit) | success | 2026-12-28T09:22:51Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628329487 |
| CodeQL | success | 2026-12-28T09:26:32Z | https://github.com/nori72ny/myAIspecials/runs/161630836414 |
| Dependency Review | success | 2026-12-28T09:22:06Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628329095 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T09:35:50Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161635930824 |
| Scorecard | neutral | 2026-12-28T09:22:14Z | https://github.com/nori72ny/myAIspecials/runs/161628498099 |
| Scorecard Analysis | success | 2026-12-28T09:22:19Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174566/job/161628328693 |
| Secret scanning (Gitleaks) | success | 2026-12-28T09:22:09Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628329465 |
| Verify Quality & Code Guidelines | success | 2026-12-28T09:29:56Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174581/job/161628329373 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T09:35:50Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161635930350 |
| build-and-test (22.x) | success | 2026-12-28T09:34:52Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628474206 |
| build-and-test (24.x) | success | 2026-12-28T09:35:50Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174591/job/161628474155 |
| isolated-session | success | 2026-12-28T09:32:31Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174574/job/161628328966 |
| postgres-concurrency (16) | success | 2026-12-28T09:22:31Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174574/job/161628329431 |
| postgres-concurrency (18) | success | 2026-12-28T09:22:32Z | https://github.com/nori72ny/myAIspecials/actions/runs/52265174574/job/161628329433 |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DB事前確認SQLの実DB実行、実DBマイグレーション
  適用（最重要・未適用）、実DBでの複数インスタンス失効・DB障害時
  503実証、Preview運用・ロールバック実測、本番既定OFF実値、
  interop発行UIの実画面往復、実機・モバイル幅、外部合格
  （全軸9.0以上・重大0）。

## 9.15指摘対応（2026-12-28、履歴確認の強制と異常系拡充）

外部再検査9.15/10（不合格）を受け、実DB事前確認SQL
（docs/OWNER_AUTH_REAL_DB_PRECHECK_2026-12-28.sql）の履歴確認を
任意・別途実施から最終判定への必須組み込みへ変更し、異常系を
拡充した。実DBへの接続・読み取り確認・マイグレーション適用は
未実施。合格とは言わない。

- 履歴確認の強制: 履歴テーブル
  supabase_migrations.schema_migrations が存在し、
  version='20261225200000' の記録が無いことを本スクリプト内の
  DOブロック（動的SELECTのみ、読み取り専用トランザクション内）で
  確認し、migration_history_table_exists と
  migration_history_record_absent の両方を
  overall_ready_for_apply_decision の必須条件にした。
  履歴テーブル無し・読取失敗（unknown）・記録ありはすべて false。
  任意クエリAは廃止した。
- 異常系拡充: 統合テスト P8〜P15 を追加（履歴記録あり／
  履歴テーブル無し／存在しない接続ユーザー・空文字／
  BYPASSRLS喪失／想定外ロールへの所属／接続ユーザーへの
  想定外ロールの所属（逆方向、専用ロールで固定）／public
  スキーマへの PUBLIC CREATE／対象テーブル実在）。
  正常系 P2 は履歴テーブル（記録なし）がある構成でのみ true。

### 親headのCI証拠

- 対象head `d19a9f753874d90ab745d94d6c39fd7ad5657ac3`
  （9.08指摘対応）のcheck-runsを2026-12-28に全件再取得した。
  生履歴47件、failureは初回 postgres-concurrency (16) 1件で
  同一head再実行により success 回復。check名ごとの最新17種類は
  完了17件・failure 0（success 14／skipped 2／neutral 1。
  skipped・neutralは成功に数えない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T11:48:24Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287850027/job/161703735953 |
| Artifact isolation (chromium) | success | 2026-12-28T11:44:38Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703736449 |
| Artifact isolation (firefox) | success | 2026-12-28T11:44:42Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703736471 |
| Artifact isolation (webkit) | success | 2026-12-28T11:44:49Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703736333 |
| CodeQL | success | 2026-12-28T11:04:10Z | https://github.com/nori72ny/myAIspecials/runs/161682748254 |
| Dependency Review | success | 2026-12-28T11:43:46Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703736127 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T11:59:15Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161711811887 |
| Scorecard | neutral | 2026-12-28T11:01:39Z | https://github.com/nori72ny/myAIspecials/runs/161681415734 |
| Scorecard Analysis | success | 2026-12-28T11:44:03Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287850035/job/161703735919 |
| Secret scanning (Gitleaks) | success | 2026-12-28T11:43:49Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703736346 |
| Verify Quality & Code Guidelines | success | 2026-12-28T11:49:56Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287850012/job/161703736174 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T11:59:15Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161711812061 |
| build-and-test (22.x) | success | 2026-12-28T11:59:15Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703858768 |
| build-and-test (24.x) | success | 2026-12-28T11:57:57Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849909/job/161703858802 |
| isolated-session | success | 2026-12-28T11:50:36Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849912/job/161703736034 |
| postgres-concurrency (16) | success | 2026-12-28T11:44:18Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849912/job/161703736374 |
| postgres-concurrency (18) | success | 2026-12-28T11:44:10Z | https://github.com/nori72ny/myAIspecials/actions/runs/52287849912/job/161703736936 |

- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: 実DB事前確認SQLの実DB実行、実DBマイグレーション
  適用（最重要・未適用）、実DBでの複数インスタンス失効・DB障害時
  503実証、Preview運用・ロールバック実測、本番既定OFF実値、
  interop発行UIの実画面往復、実機・モバイル幅、外部合格
  （全軸9.0以上・重大0）。

## 9.22指摘対応（2026-12-29、履歴SELECT権限不足の固定・CI証拠・Preview区別）

外部再検査9.22/10（前回9.15/10から+0.07、不合格、重大0件、
運用8.8のみ9.0未達で合格まであと0.2）を受け、指摘M-02〜M-04を
隔離修正した。実DBへの接続・読み取り確認・マイグレーション適用、
マージ・本番公開・認証ONはしていない。費用$0。合格とは言わない。

### M-02 履歴SELECT権限不足テスト

- 統合テスト P16/P17 を追加した。P16は履歴テーブルが存在し
  スキーマUSAGEはあるが実行ロールにテーブルSELECT権限が無い構成で、
  migration_history_table_exists=true、
  migration_history_record_absent=false、
  overall_ready_for_apply_decision=false を固定する。SELECTを
  与えれば同じ実行ロールでtrueに戻ることも固定し、権限不足だけが
  falseの原因であることを示す。P17はスキーマUSAGE自体が無い
  場合も履歴確認不能としてfalseを固定する。
- 事前確認SQLの履歴確認節に、実行ロールに必要な権限
  （supabase_migrationsのUSAGEとschema_migrationsのSELECT）と、
  不足時はunknownで最終判定falseになること、判定を通すために
  権限を広げてはならないことを明記した。
- ローカルには実Postgres環境が無いため、P16/P17の実行確認は
  push後のCI postgres-concurrency (16/18) が証拠になる
  （現時点UNVERIFIED）。

### M-03 親headのCI証拠

- 対象head `f008f7f2d10fff03d533c5bf38046345d4b19cd6`
  （9.15指摘対応、履歴確認強制・異常系P1〜P15）のcheck-runsを
  2026-12-29に再取得した。完了17件・failure 0
  （success 14／skipped 2／neutral 1。skipped・neutralは
  成功に数えない）。

| check | 結果 | 完了日時 (UTC) | 実行URL |
|---|---|---|---|
| Analyze (javascript-typescript) | success | 2026-12-28T15:02:31Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676923/job/161814364846 |
| Artifact isolation (chromium) | success | 2026-12-28T14:59:49Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814365711 |
| Artifact isolation (firefox) | success | 2026-12-28T14:59:35Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814366130 |
| Artifact isolation (webkit) | success | 2026-12-28T15:00:19Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814365971 |
| CodeQL | success | 2026-12-28T15:02:26Z | https://github.com/nori72ny/myAIspecials/runs/161816628464 |
| Dependency Review | success | 2026-12-28T14:58:54Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814366082 |
| Generate CHANGELOG & GitHub Release | skipped | 2026-12-28T15:14:57Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161824543477 |
| Scorecard | neutral | 2026-12-28T14:59:16Z | https://github.com/nori72ny/myAIspecials/runs/161814681060 |
| Scorecard Analysis | success | 2026-12-28T14:59:22Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320677073/job/161814365376 |
| Secret scanning (Gitleaks) | success | 2026-12-28T14:58:59Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814365383 |
| Verify Quality & Code Guidelines | success | 2026-12-28T15:05:05Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676903/job/161814364834 |
| Verify main SHA in Vercel production | skipped | 2026-12-28T15:14:57Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161824543500 |
| build-and-test (22.x) | success | 2026-12-28T15:14:57Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814539992 |
| build-and-test (24.x) | success | 2026-12-28T15:11:29Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676907/job/161814539867 |
| isolated-session | success | 2026-12-28T15:06:16Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676936/job/161814365956 |
| postgres-concurrency (16) | success | 2026-12-28T14:59:20Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676936/job/161814366491 |
| postgres-concurrency (18) | success | 2026-12-28T14:59:20Z | https://github.com/nori72ny/myAIspecials/actions/runs/52320676936/job/161814366272 |

### M-04 Preview実測と本番未確認の区別

| 区分 | 状態 | 根拠・head |
|---|---|---|
| Previewログイン往復 (a)〜(e) | 実測済み | head `d9db36f5`、第11節。Preview専用秘密3件は実測後に削除し無効確認済み |
| Preview秘密の本番流用 | していない | Previewスコープのみ登録・削除。本番へ流用しない |
| 本番の認証有効化 | 未実施 | 既定OFFの影配線。本番環境変数の既定OFF実値は未確認 |
| 実DBマイグレーション | 未適用 | 事前確認SQLの実DB実行自体が未実施（アクセス権確認が先） |
| Preview運用・ロールバック | 未実測 | Preview実測はログイン往復のみで、運用・切り戻しの証拠ではない |
| 複数インスタンス失効・DB障害時503 | 実DBでは未実証 | CI使い捨てDBの統合試験のみ |

- Preview実測はログイン往復の動作証拠であり、本番公開・実DB適用・
  本番既定OFF実値・ロールバック可否の証拠として読み替えない。
- 本節追加による新headのSHA・CI内訳は自己参照のため、PR本文へ
  最終head基準で記録する。過去headのCI実績を新headへ転用しない。
- 未確認のまま: P16/P17のCI実行、実DB事前確認SQLの実DB実行、
  実DBマイグレーション適用（最重要・未適用）、実DBでの
  複数インスタンス失効・DB障害時503実証、Preview運用・
  ロールバック実測、本番既定OFF実値、interop発行UIの実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上・重大0）。

## 9.27節（2026-12-29）

- 外部再検査（head `31ad4ff2`）: 9.22→9.27/10（+0.05）、運用8.8のみ
  9.0未達、重大0。不合格。実DB未適用が最重要の未完了。
- M-02対応: `docs/OWNER_AUTH_ROLLBACK_2026-12-29.sql` を追加。
  認証OFF前提・所有者ロールのみ・既定ROLLBACKのドライラン・
  未適用時は例外で停止（fail-closed）・履歴レコードは監査証跡として
  残す。実DB実行は未実施（UNVERIFIED）。
- M-03対応: `docs/OWNER_AUTH_MONITORING_RECOVERY_DRILL_2026-12-29.md`
  を追加。監視6信号とPreview復旧訓練6手順を固定。訓練自体は未実施。
- 本節追加による新headのCI内訳はPR本文へ最終head基準で記録する。

## 9.28節（2026-12-29）

- 外部再検査: 9.27→9.28/10（+0.01）、運用8.9のみ9.0未達、重大0。
  不合格。実DB未適用が最重要の未完了。
- P1対応（隔離準備、pushなし）: ロールバックSQLへ部分状態
  （片方だけ存在）での停止と実測記録項目を追加し、監視・復旧
  手順へ監視接続詳細（既存ログと読み取り専用確認のみ、外部
  監視サービス追加なし、費用$0）とロールバック実測表を追加した。
- 監視接続・通知・ロールバック実測・復旧訓練は未実施
  （UNVERIFIED）。実DB適用・マージ・公開・認証ONはしていない。

## 9.28据え置き節（2026-12-30、運用8.9指摘の隔離修正準備）

- 外部再検査: 9.28/10据え置き（前回9.28/10から±0）、運用8.9のみ
  9.0未達、重大0。不合格。合格まで運用あと0.1。実DB未適用が
  最重要の未完了であり、本節は隔離準備のみ（pushなし、費用$0）。
  実DB適用・マージ・本番公開・認証ONはしていない。
- ロールバック誤操作防止: `docs/OWNER_AUTH_ROLLBACK_2026-12-29.sql`
  へ、モード別確認トークン（置換忘れ・末尾だけCOMMIT書き換えでは
  確定しない。ドライランは末尾の意図的中断で必ずロールバック）、
  対象DB名照合、実行ロール・所有者検証、形状検証（通常テーブル・
  RLS有効・期待カラム6件・CHECK制約3件）、履歴レコード存在検証、
  アドバイザリロックによる同時実行排他、排他ロック取得、
  IF EXISTSなしのDROPを追加した。例外後は `rollback;` 単独実行で
  トランザクションを閉じる手順も明記した。
- 監視実運用化: `docs/OWNER_AUTH_MONITORING_RECOVERY_DRILL_2026-12-29.md`
  へ運用リズム（ON前日次・ON直後24時間の3回確認・日次/週次・
  月次Preview訓練、既存巡回へ相乗りし新規ジョブなし、外部監視
  サービス追加なし）、停止基準5件（先にOFFへ戻し、テーブル削除は
  初動に含めない）、記録様式を追加した。監視接続・実測は未実施。
- 再適用手順: 同手順書へ、履歴レコードを消さず新バージョンの
  マイグレーションで再適用する手順を追加した。事前確認SQLは
  履歴記録ありで overall=false が期待値とし、falseの理由が
  履歴のみであることの項目別確認、適用は認証OFFのまま、ONは
  別承認、ON直後確認のやり直しまでを固定した。再適用は未実施。
- 検証固定: 統合テストへロールバック誤操作ケースR1〜R11を追加した
  （置換忘れ・DB取り違え・末尾だけCOMMIT・モード/トークン不一致・
  予約ロール・ドライラン意図的中断・部分状態・形状改変・履歴欠落・
  正規commitと履歴残存・DDL再実行後のverifySchema）。
  ローカルに実Postgres環境が無いため実行確認はpush後のCI
  postgres-concurrency (16/18) が証拠になる（現時点UNVERIFIED）。
- 未確認のまま: R1〜R11のCI実行、実DB事前確認・適用・ロールバック
  実測・再適用、監視接続・通知、復旧訓練、本番既定OFF実値、
  interop発行UIの実画面往復、実機・モバイル幅、外部合格
  （全軸9.0以上・重大0）。

## 9.20節（2026-12-30、M-01/M-02隔離修正準備）

- 外部再検査: 9.28→9.20/10（-0.08）、検証8.9・運用8.8が9.0未達、
  重大0。不合格。実DB未適用が最重要の未完了であり、本節は
  隔離準備のみ（pushなし、費用$0）。実DB適用・マージ・
  本番公開・認証ONはしていない。
- M-01 プロジェクト識別: DB名単独では識別できない（Supabaseでは
  通常どのプロジェクトも 'postgres'）ため、事前確認SQLへ
  2段階識別を追加した。第1段階はダッシュボードの project ref と
  接続先の画面照合のうえ指紋（DB名・database_oid・
  system_identifier）を記録する回で、overall=false が正常。
  第2段階は記録した指紋を置換して再実行し project_identified が
  true でなければ overall は true にならない。ロールバックSQLも
  同じ指紋（DB名＋system_identifier）の一致を必須とし、指紋が
  読めない場合も例外で止まる。SQL単体では project ref そのものは
  証明できない限界を手順書へ明記し、画面照合の省略を禁止した。
  判定を通すための権限拡大（pg_monitor付与等）は禁止のまま。
- M-02 形状検証完全一致: ロールバックSQLの形状検証を件数
  （カラム6件・CHECK名3件）から verifySchema() と同定義の
  完全一致へ置換した（カラム名・型・NOT NULL・デフォルト、
  主キー定義、CHECK定義文字列、制約総数、インデックス総数と
  期限インデックス定義、ポリシー／利用者トリガー／ルール0件、
  付与先・権限種別・grant option・列単位ACL、service_role の
  CRUD 8件、テーブルコメント、RLS有効・FORCEなし・永続・非分割）。
- 検証固定: 統合テストへ P18〜P20（指紋不一致・第1段階記録回・
  DB名不一致）と R10〜R14（指紋不一致、カラム改名、同名CHECK
  弱体化、デフォルト改変・ポリシー追加・anon付与、復旧後の
  ドライラン再通過）を追加し、従来の R10/R11 は R15/R16 へ
  繰り下げた。ローカルに実Postgres環境が無いため実行確認は
  push後のCI postgres-concurrency (16/18) が証拠になる
  （現時点UNVERIFIED）。
- 未確認のまま: P18〜P20・R10〜R16のCI実行、実DB事前確認
  （指紋記録を含む）・適用・ロールバック実測・再適用、監視接続・
  通知、復旧訓練、本番既定OFF実値、interop発行UI実画面往復、
  実機・モバイル幅、外部合格（全軸9.0以上・重大0）。

## 9.22節（2026-12-30、M-04/M-05隔離修正準備）

- 外部再検査: 9.20→9.22/10（+0.02）、検証8.9・運用8.9が
  9.0未達、重大0。不合格。実DB未適用が最重要の未完了であり、
  本節は隔離準備のみ（pushなし、費用$0）。実DB適用・マージ・
  本番公開・認証ONはしていない。
- M-04 IPハッシュHMAC化: ログイン試行制限の共有ストア用キーが
  素のSHA-256（`origin.owner.attempt.v1:ip:<IP>`）で、DBが漏れれば
  IPv4全数探索等の辞書攻撃でIPを復元できた。署名鍵による
  HMAC-SHA256（`ownerLoginAttemptKey`、プレフィックス
  `origin.owner.attempt.v2:` でセッション署名・CSRFとドメイン分離）
  へ置換した。IP別・全体の両キーが対象。出力は従来どおりhex64で
  ストアのキー形式（CHECK制約）・スキーマは不変。鍵ローテーション
  時は試行窓（60秒）のカウンタが切り替わるが、リセットは最大で
  窓1つ分に限られる。
- M-05 指紋読取不能時停止: 事前確認SQLは指紋（pg_control_system）
  が読めない場合に `unknown` として後続の診断・判定まで進み、
  overall=false にするだけだった。複数結果セットの中で見落として
  適用へ進む余地があるため、ロールバックSQLと同じく例外
  （`precheck project fingerprint unreadable; stopping for
  decision`）でその場で停止するよう変更した。第1段階の記録回でも
  読めなければ記録できないため停止が正しい。判定を通すための
  権限拡大（pg_monitor付与等）は禁止のまま。手順書にも例外停止と
  `rollback;` 単独実行でのトランザクション終了を明記した。
- 検証固定: 単体テストへ HMAC キーの決定性・素ハッシュ不一致・
  鍵依存・種別分離を追加し、ルーターテストでストアへ渡る2キーが
  HMACであり候補IPの素ハッシュと一致しないことを固定した
  （ownerSessionAuth＋ownerSessionRouter 37件合格、ローカル実行）。
  統合テストへ P21（指紋が読めない実行ロールでは第2段階・
  第1段階記録回とも例外停止し、権限を戻せば判定へ到達）を
  追加した。初回push（716daffa）で CI postgres-concurrency
  (16/18) が failure となり、真因は素のPostgresでは
  pg_control_system() が PUBLIC EXECUTE（proacl null）で
  pg_monitor 剥奪だけでは読めてしまうことと判明した
  （埋め込みPostgresで再現・確認）。P21 は使い捨てDB内だけで
  PUBLIC EXECUTE を剥奪して制限環境を再現する形へ是正した。
  実DBではこの剥奪・付与を行わない。P21 の実行確認は是正後
  pushのCI postgres-concurrency (16/18) が証拠になる
  （現時点UNVERIFIED）。
- 未確認のまま: P21のCI実行、実DB事前確認（指紋記録を含む）・
  適用・ロールバック実測・再適用、監視接続・通知、復旧訓練、
  本番既定OFF実値、interop発行UI実画面往復、実機・モバイル幅、
  外部合格（全軸9.0以上・重大0）。

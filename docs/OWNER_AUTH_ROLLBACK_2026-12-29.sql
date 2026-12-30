-- 本物認証 ロールバックSQL（2026-12-29、外部9.27 M-02対応）
-- 誤操作防止強化（2026-12-30、外部9.28据え置き・運用8.9指摘対応、隔離準備）
-- プロジェクト識別・形状完全一致（2026-12-30、外部9.20 M-01/M-02対応、隔離準備）
-- 対象: supabase/migrations/20261225200000_origin_owner_session_store.sql
--
-- 前提（実行前に必ず確認。1つでも欠けたら実行しない）:
--   1. ORIGIN_OWNER_AUTH_ENABLED が未設定または 'true' 以外（認証OFF）で、
--      status・画面ボタン承認・SOLA interop新規発行が503であること。
--      認証ONのまま実行すると全セッション失効・ログイン試行記録消失になる。
--   2. 対象プロジェクトが事前確認の記録と一致すること。DB名単独では
--      識別できない（Supabaseでは通常どのプロジェクトも 'postgres'）
--      ため、事前確認で記録した指紋（DB名＋クラスタ一意の
--      system_identifier）との一致を本SQLでも必須とする。指紋の
--      記録が無い場合は実行せず、事前確認SQLのプロジェクト識別
--      手順（画面照合→指紋記録→照合）からやり直す。
--   3. 実行はテーブル所有者ロール（またはスーパーユーザー）のみ。
--      anon/authenticated/service_role/authenticator では実行しない。
--   4. 実切り戻し（COMMIT）は別途明示承認がある場合のみ。承認なしは
--      ドライランまでで止める。
--
-- 誤操作防止の仕組み（置換忘れ・取り違えはすべて例外で停止する）:
--   - 確認トークン: モードごとに異なる定型句を正確に入力しないと止まる。
--     ドライラン用トークンのまま末尾だけ COMMIT に変えても止まる。
--   - プロジェクト指紋: 事前確認で記録したDB名と
--     system_identifier の両方が実測と一致しないと止まる
--     （DB名が同じ別プロジェクトでの実行防止。指紋が読めない
--     場合も止まる）。
--   - 実行ロール・テーブル所有者・形状の完全一致（verifySchema と
--     同定義: カラム名・型・NOT NULL・デフォルト、主キー定義、
--     CHECK定義、インデックス総数と期限インデックス定義、
--     ポリシー／利用者トリガー／ルール0件、付与先・権限種別・
--     grant option、列単位ACLなし、テーブルコメント）・
--     履歴レコードの存在を検証し、同名の別物や部分状態
--     （片方だけ存在）は消さずに止まる。件数だけの一致では通さない。
--   - 同時実行はアドバイザリロックで排他し、二重実行を止める。
--   - 既定は末尾 ROLLBACK（ドライラン）。ドライランは末尾で意図的に
--     例外を起こしてトランザクションを中断するため、末尾だけを
--     COMMIT に書き換えても確定しない（中断中の COMMIT は
--     ロールバックになる）。実切り戻しは、モードとトークンを
--     commit 用に変える操作と、末尾を COMMIT に変える操作の
--     両方が必要（片方だけでは確定しない）。
--
-- 例外で止まった場合は、トランザクションが中断状態のまま残る。
-- 再試行の前に rollback; だけを単独で実行してから、原因を確認する。
-- 実DB未適用の現時点では対象が存在せず、例外で停止する（fail-closed）。
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- 置換箇所は下の4行のみ。秘密値ではない（定型句・指紋・モード）。
-- ドライラン: mode='dry-run'、confirm='DRYRUN_ROLLBACK_OWNER_AUTH_20261225200000'
-- 実切り戻し: mode='commit'、confirm='COMMIT_ROLLBACK_OWNER_AUTH_20261225200000'
-- expected_db / expected_system_id は事前確認で記録した
-- プロジェクト指紋に置換する（記録が無ければ実行しない）。
select set_config('origin_auth.rollback_confirm', 'REPLACE_ME_CONFIRM', true) as confirm_param;
select set_config('origin_auth.rollback_expected_db', 'REPLACE_ME_DB', true) as expected_db_param;
select set_config('origin_auth.rollback_expected_system_id', 'REPLACE_ME_SYSTEM_ID', true) as expected_system_id_param;
select set_config('origin_auth.rollback_mode', 'dry-run', true) as mode_param;

-- 実測記録: 実行日時・実行ロール種別・下記件数・所要時間・例外有無のみ。
-- 行内容・ハッシュ・秘密値は記録しない。
select clock_timestamp() as rollback_started_at, current_user as executor_role,
       current_database() as database_name;

do $$
declare
  confirm_token text := current_setting('origin_auth.rollback_confirm', true);
  expected_db text := current_setting('origin_auth.rollback_expected_db', true);
  expected_system_id text := current_setting('origin_auth.rollback_expected_system_id', true);
  actual_system_id text;
  mode text := current_setting('origin_auth.rollback_mode', true);
  revoked_exists boolean := to_regclass('public.origin_owner_revoked_sessions') is not null;
  attempts_exists boolean := to_regclass('public.origin_owner_login_attempts') is not null;
  history_record_exists boolean;
begin
  -- モードと確認トークンの組が正確でなければ止まる（置換忘れ含む）
  if mode = 'dry-run' then
    if confirm_token is distinct from 'DRYRUN_ROLLBACK_OWNER_AUTH_20261225200000' then
      raise exception 'rollback confirmation mismatch (dry-run); stopping';
    end if;
  elsif mode = 'commit' then
    if confirm_token is distinct from 'COMMIT_ROLLBACK_OWNER_AUTH_20261225200000' then
      raise exception 'rollback confirmation mismatch (commit); stopping';
    end if;
  else
    raise exception 'rollback mode must be dry-run or commit; stopping';
  end if;

  -- 実行ロール制限
  if current_user in ('anon', 'authenticated', 'service_role', 'authenticator') then
    raise exception 'rollback executor role is not allowed; stopping';
  end if;

  -- プロジェクト指紋の照合（M-01）: DB名単独では識別できないため、
  -- 事前確認で記録した system_identifier との一致も必須とする。
  -- 指紋が読めない場合（権限不足等）も止まる。判定を通すために
  -- 権限を広げてはならない。
  begin
    select system_identifier::text into actual_system_id
    from pg_control_system();
  exception when others then
    raise exception 'rollback project fingerprint unreadable; stopping for decision';
  end;
  if expected_db is null or expected_db = 'REPLACE_ME_DB'
     or expected_db <> current_database()
     or expected_system_id is null
     or expected_system_id = 'REPLACE_ME_SYSTEM_ID'
     or expected_system_id <> actual_system_id then
    raise exception 'rollback project fingerprint mismatch; stopping';
  end if;

  -- 同時・二重実行の排他（トランザクション終了で自動解放）
  if not pg_try_advisory_xact_lock(
       hashtextextended('origin_owner_auth_rollback_20261225200000', 0)) then
    raise exception 'another rollback is in progress; stopping';
  end if;

  -- 未適用・部分状態では消さずに止まる
  if not revoked_exists and not attempts_exists then
    raise exception 'rollback target tables do not exist (migration not applied); stopping';
  end if;
  if revoked_exists <> attempts_exists then
    raise exception 'partial state: only one rollback target table exists; stopping for decision';
  end if;

  -- 同名の別物を消さない: 形状は verifySchema() と同定義で
  -- 完全一致を要求する（M-02。件数だけの一致では通さない）。
  -- 通常テーブル・RLS有効（FORCEなし）・永続・非分割であること
  if exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('origin_owner_revoked_sessions',
                        'origin_owner_login_attempts')
      and (c.relkind <> 'r' or not c.relrowsecurity
           or c.relforcerowsecurity or c.relpersistence <> 'p'
           or c.relispartition)
  ) then
    raise exception 'rollback target shape mismatch (relkind/RLS); stopping for decision';
  end if;

  -- カラム完全一致: 名前・型・NOT NULL・デフォルトまで一致し、
  -- 総数も6件であること（改名・型変更・デフォルト改変を通さない）
  if (select count(*) from information_schema.columns
      where table_schema = 'public'
        and table_name in ('origin_owner_revoked_sessions',
                           'origin_owner_login_attempts')) <> 6
     or (select count(*) from information_schema.columns
         where table_schema = 'public' and is_nullable = 'NO'
           and (table_name, column_name, data_type,
                coalesce(column_default, '')) in (
             ('origin_owner_revoked_sessions', 'sid_hash', 'text', ''),
             ('origin_owner_revoked_sessions', 'expires_at',
              'timestamp with time zone', ''),
             ('origin_owner_revoked_sessions', 'created_at',
              'timestamp with time zone', 'now()'),
             ('origin_owner_login_attempts', 'key_hash', 'text', ''),
             ('origin_owner_login_attempts', 'window_start',
              'timestamp with time zone', ''),
             ('origin_owner_login_attempts', 'attempt_count',
              'integer', '1'))) <> 6 then
    raise exception 'rollback target shape mismatch (columns exact); stopping for decision';
  end if;

  -- 制約完全一致: 主キー定義2件・CHECK定義3件が定義文字列まで
  -- 一致し、制約総数も主キー＋CHECKのみであること（同名で
  -- 弱体化したCHECKやUNIQUE/FK追加を通さない。PostgreSQL 18 の
  -- NOT NULL 制約 contype 'n' は0件または6件だけ許す）
  if (select count(*) from pg_constraint con
      join pg_class c on c.oid = con.conrelid
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and con.contype = 'p' and (
        (c.relname = 'origin_owner_revoked_sessions'
         and pg_get_constraintdef(con.oid) = 'PRIMARY KEY (sid_hash)')
        or (c.relname = 'origin_owner_login_attempts'
         and pg_get_constraintdef(con.oid)
             = 'PRIMARY KEY (key_hash, window_start)'))) <> 2
     or (select count(*) from pg_constraint con
         join pg_class c on c.oid = con.conrelid
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and con.contype = 'c' and (
           (con.conname = 'origin_owner_revoked_sid_hash_format'
            and c.relname = 'origin_owner_revoked_sessions'
            and pg_get_constraintdef(con.oid)
                = 'CHECK ((sid_hash ~ ''^[0-9a-f]{64}$''::text))')
           or (con.conname = 'origin_owner_login_attempts_key_format'
            and c.relname = 'origin_owner_login_attempts'
            and pg_get_constraintdef(con.oid)
                = 'CHECK ((key_hash ~ ''^[0-9a-f]{64}$''::text))')
           or (con.conname = 'origin_owner_login_attempts_count_positive'
            and c.relname = 'origin_owner_login_attempts'
            and pg_get_constraintdef(con.oid)
                = 'CHECK ((attempt_count >= 1))'))) <> 3
     or (select count(*) from pg_constraint con
         join pg_class c on c.oid = con.conrelid
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and con.contype <> 'n'
           and c.relname in ('origin_owner_revoked_sessions',
                             'origin_owner_login_attempts')) <> 5
     or (select count(*) from pg_constraint con
         join pg_class c on c.oid = con.conrelid
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and con.contype = 'n'
           and c.relname in ('origin_owner_revoked_sessions',
                             'origin_owner_login_attempts')) not in (0, 6) then
    raise exception 'rollback target shape mismatch (constraints exact); stopping for decision';
  end if;

  -- インデックス完全一致: 主キー2件＋期限インデックス1件のみで、
  -- 期限インデックスの定義文字列まで一致すること
  if (select count(*) from pg_index i
      join pg_class tc on tc.oid = i.indrelid
      join pg_namespace n on n.oid = tc.relnamespace
      where n.nspname = 'public'
        and tc.relname in ('origin_owner_revoked_sessions',
                           'origin_owner_login_attempts')) <> 3
     or not exists (
       select 1 from pg_index i
       join pg_class ic on ic.oid = i.indexrelid
       join pg_class tc on tc.oid = i.indrelid
       join pg_namespace n on n.oid = tc.relnamespace
       where n.nspname = 'public'
         and ic.relname = 'origin_owner_revoked_expires_idx'
         and tc.relname = 'origin_owner_revoked_sessions'
         and i.indisvalid and i.indisready and not i.indisunique
         and i.indpred is null
         and pg_get_indexdef(i.indexrelid) =
           'CREATE INDEX origin_owner_revoked_expires_idx ON public.origin_owner_revoked_sessions USING btree (expires_at)') then
    raise exception 'rollback target shape mismatch (indexes exact); stopping for decision';
  end if;

  -- 追加定義の不存在: ポリシー・利用者トリガー・ルールは0件
  if exists (select 1 from pg_policies
             where schemaname = 'public'
               and tablename in ('origin_owner_revoked_sessions',
                                 'origin_owner_login_attempts'))
     or exists (select 1 from pg_trigger tr
                join pg_class c on c.oid = tr.tgrelid
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and not tr.tgisinternal
                  and c.relname in ('origin_owner_revoked_sessions',
                                    'origin_owner_login_attempts'))
     or exists (select 1 from pg_rewrite rw
                join pg_class c on c.oid = rw.ev_class
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public'
                  and c.relname in ('origin_owner_revoked_sessions',
                                    'origin_owner_login_attempts')) then
    raise exception 'rollback target shape mismatch (policies/triggers/rules); stopping for decision';
  end if;

  -- 権限完全一致: 付与先は所有者と service_role のみ、非所有者は
  -- CRUDのみで grant option なし、列単位ACLなし、service_role の
  -- CRUD 8件（2テーブル×4）が揃っていること
  if exists (select 1 from pg_class c
             join pg_namespace n on n.oid = c.relnamespace
             cross join lateral aclexplode(c.relacl) acl
             where n.nspname = 'public'
               and c.relname in ('origin_owner_revoked_sessions',
                                 'origin_owner_login_attempts')
               and acl.grantee <> c.relowner
               and (acl.grantee not in (select oid from pg_roles
                                        where rolname = 'service_role')
                    or acl.is_grantable
                    or acl.privilege_type not in
                         ('SELECT', 'INSERT', 'UPDATE', 'DELETE')))
     or exists (select 1 from pg_attribute a
                join pg_class c on c.oid = a.attrelid
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and a.attacl is not null
                  and c.relname in ('origin_owner_revoked_sessions',
                                    'origin_owner_login_attempts'))
     or (select count(*) from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         cross join lateral aclexplode(c.relacl) acl
         where n.nspname = 'public'
           and c.relname in ('origin_owner_revoked_sessions',
                             'origin_owner_login_attempts')
           and acl.grantee = (select oid from pg_roles
                              where rolname = 'service_role')
           and acl.privilege_type in
                 ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) <> 8 then
    raise exception 'rollback target shape mismatch (acl exact); stopping for decision';
  end if;

  -- テーブルコメント完全一致（マイグレーション記載と同一であること）
  if (select count(*) from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and (
        (c.relname = 'origin_owner_revoked_sessions'
         and obj_description(c.oid, 'pg_class') =
           'Server-only revoked owner-session sid hashes with expiry. Never delete before expiry.')
        or (c.relname = 'origin_owner_login_attempts'
         and obj_description(c.oid, 'pg_class') =
           'Server-only hashed login-attempt counters per fixed window.'))) <> 2 then
    raise exception 'rollback target shape mismatch (comments exact); stopping for decision';
  end if;

  -- 所有者ロール（またはスーパーユーザー）以外は実行できない
  if not exists (select 1 from pg_roles
                 where rolname = current_user and rolsuper)
     and exists (
       select 1
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname in ('origin_owner_revoked_sessions',
                           'origin_owner_login_attempts')
         and c.relowner <> (select oid from pg_roles where rolname = current_user)
     ) then
    raise exception 'rollback executor is not the table owner; stopping';
  end if;

  -- 履歴レコードが無い／読めない状態は不整合として止まる
  -- （別経路で作られた同名テーブルを消さないため）
  if to_regclass('supabase_migrations.schema_migrations') is null then
    raise exception 'migration history table missing; stopping for decision';
  end if;
  begin
    execute 'select exists (select 1 from supabase_migrations.schema_migrations '
         || 'where version = $1)'
      into history_record_exists
      using '20261225200000';
  exception when others then
    raise exception 'migration history unreadable; stopping for decision';
  end;
  if not history_record_exists then
    raise exception 'migration history record absent; stopping for decision';
  end if;
end $$;

-- 他セッションの書き込みと競合しないよう排他ロックを取る
-- （lock_timeout 5秒で取れなければ例外で止まる）
lock table public.origin_owner_login_attempts in access exclusive mode;
lock table public.origin_owner_revoked_sessions in access exclusive mode;

-- 戻す前に件数だけ記録する（内容・ハッシュは出力しない）
select
  (select count(*) from public.origin_owner_revoked_sessions) as revoked_rows,
  (select count(*) from public.origin_owner_login_attempts) as attempt_rows;

-- 存在・形状は検証済みのため IF EXISTS は付けない
-- （想定外に消えていたら例外で止まる）
drop table public.origin_owner_login_attempts;
drop table public.origin_owner_revoked_sessions;

-- 履歴レコードは消さない（適用・切り戻しの監査証跡として残す）。
-- 再適用は同バージョンの再実行では行われない。再適用手順は
-- OWNER_AUTH_MONITORING_RECOVERY_DRILL_2026-12-29.md の再適用節に従い、
-- 新バージョンのマイグレーションとして別途承認・検証する。

select
  to_regclass('public.origin_owner_revoked_sessions') is null as revoked_dropped,
  to_regclass('public.origin_owner_login_attempts') is null as attempts_dropped,
  clock_timestamp() as rollback_finished_at;
-- ドライラン（ROLLBACK）後は件数を再確認し、ドライラン前と一致することを
-- 実測記録へ残す。実切り戻し（COMMIT）後は status・発行口2件503・
-- health ok・通常質問200 を確認してから完了とする。

-- ドライランはここで意図的に中断する（正常なドライラン完了の合図）。
-- この例外により、末尾を COMMIT に書き換えていても確定しない。
-- 例外後は rollback; だけを単独で実行してトランザクションを閉じる。
do $$
begin
  if current_setting('origin_auth.rollback_mode', true) = 'dry-run' then
    raise exception 'dry-run complete: intentional abort, no changes committed';
  end if;
end $$;

rollback; -- ドライラン。実切り戻し時のみ、mode/confirmをcommit用に変えたうえで commit; に変更する

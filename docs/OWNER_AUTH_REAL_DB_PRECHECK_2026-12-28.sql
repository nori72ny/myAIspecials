-- 本物認証 実DB事前確認SQL（読み取り専用、2026-12-28、M-01対応）
--
-- 目的: マイグレーション 20261225200000_origin_owner_session_store.sql を
-- 実DBへ適用する「前」に、適用先の構成が verifySchema() の前提
-- （src/server/ownerSessionSharedStore.ts）と一致するかを、DBを一切
-- 変更せずに確認する。本ファイルの実行は適用承認ではない。
--
-- プロジェクト識別（2026-12-30、外部9.20 M-01対応）:
--   DB名だけではプロジェクトを識別できない（Supabaseではどの
--   プロジェクトでも通常 'postgres'）。識別は次の2段階で行い、
--   どちらか欠けたら最終判定は false になる。
--   第1段階（記録）: 実行前に、接続先が対象プロジェクトであることを
--     ダッシュボードのプロジェクト参照（project ref）と接続先
--     ホストの照合で確認し、refを証拠文書へ記録する。そのうえで
--     expected_db / expected_system_id を置換せずに1回実行し、
--     出力される指紋（database_name・database_oid・
--     system_identifier）を記録する。この回は project_identified が
--     false で overall も false になるのが正常である。
--     system_identifier はクラスタごとに一意であり、別プロジェクト
--     では一致しない。SQL単体では project ref そのものは証明
--     できないため、第1段階の画面照合を省略してはならない。
--   第2段階（照合）: 記録した指紋を expected_db /
--     expected_system_id へ置換して再実行し、project_identified が
--     true であることを確認する。以後の適用・ロールバックは
--     この指紋との一致を必須とし、別プロジェクトへの誤実行を
--     SQL側でも止める。
--   指紋が読めない場合（実行環境で pg_control_system の実行が
--   制限されている場合。素のPostgresでは PUBLIC EXECUTE だが
--   Supabase等では制限され得る）は、その場で例外を出して停止する
--   （M-05。unknown のまま後続の診断・判定へ進まない。第1段階の
--   記録もできないため、記録回でも停止が正しい）。
--   判定を通すために権限を広げてはならない。既に権限を持つ
--   実行ロールで実行できない場合は停止して構成を確認する。
--
-- 使い方:
--   1. 上のプロジェクト識別第1段階（画面照合と指紋記録）を行う。
--      一致しない／アクセスできない場合は実行せず停止する。
--   2. 下の set_config の 'REPLACE_ME' を、アプリが実際に使う接続
--      ユーザー名（環境変数の「名前と存在」から特定したロール名。
--      接続文字列・パスワード等の秘密値は書かない）に置換する。
--      置換し忘れ・存在しないロール名は最終判定で false になる。
--      expected_db / expected_system_id は第2段階で記録済み指紋に
--      置換する（第1段階では置換しない）。
--   3. 全文を1回で実行し、全クエリの結果を証拠文書の記録形式へ転記する。
--      最後の判定クエリの overall_ready_for_apply_decision が true でも
--      「適用してよい」ではなく「適用判断へ進める」だけである。
--      1つでも false なら適用へ進まず、設計修正を先に行う。
--
-- 安全性: begin transaction read only 〜 rollback で閉じる。SELECT、
-- set_config（トランザクション内のみ）、履歴レコード有無を読む
-- DOブロック（動的SELECTのみ）以外は実行しない。INSERT/UPDATE/
-- DELETE/GRANT/REVOKE/ロール変更/マイグレーション適用は含まない。
-- 記録してよいのはロール名・属性・所属・権限種別・is_grantable・
-- テーブル有無等のカタログ値のみ。秘密値は出力されない。

begin transaction read only;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- アプリ接続ユーザー名（要置換。秘密値ではないロール名のみ）
select set_config('origin_auth.app_user', 'REPLACE_ME', true) as app_user_param;
-- プロジェクト指紋の期待値（第2段階で記録済み指紋に置換。
-- 第1段階では置換せず、出力指紋を記録する。秘密値ではない）
select set_config('origin_auth.expected_db', 'REPLACE_ME_DB', true) as expected_db_param;
select set_config('origin_auth.expected_system_id', 'REPLACE_ME_SYSTEM_ID', true) as expected_system_id_param;

-- プロジェクト指紋の実測（M-05: 読めなければ例外で停止し、
-- 後続の診断・判定へ進まない。unknown のまま進めて overall=false
-- にする形は、複数結果セットの中で見落として適用へ進む余地が
-- あるため採らない。ロールバックSQLと同じ停止方式）
do $fingerprint$
declare
  sys_id text;
begin
  begin
    select system_identifier::text into sys_id from pg_control_system();
  exception when others then
    raise exception 'precheck project fingerprint unreadable; stopping for decision';
  end;
  if sys_id is null or sys_id = '' then
    raise exception 'precheck project fingerprint unreadable; stopping for decision';
  end if;
  perform set_config('origin_auth.actual_system_id', sys_id, true);
end
$fingerprint$;

-- 1. 実行文脈とプロジェクト指紋（SQL Editorの実行ロールは
--    アプリ接続ユーザーと同一とは限らない）
select current_database() as database_name,
       (select oid from pg_database
        where datname = current_database()) as database_oid,
       current_setting('origin_auth.actual_system_id', true)
         as system_identifier,
       current_user as executing_user,
       session_user as session_user_name,
       current_setting('server_version') as server_version,
       current_setting('origin_auth.app_user') as app_user_param;

-- 2. 対象2テーブルの有無・所有者・RLS（未適用なら0行が期待値。
--    1行でも出たら適用済み／別経路作成の可能性があり、適用へ進まない）
select c.relname as table_name,
       c.relkind,
       pg_get_userbyid(c.relowner) as owner_name,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('origin_owner_revoked_sessions',
                    'origin_owner_login_attempts')
order by c.relname;

-- 3. 対象2テーブルが既に存在する場合のテーブルACL展開
--    （未適用なら0行。存在する場合は PUBLIC/anon/authenticated への
--    付与、非所有者への WITH GRANT OPTION、CRUD以外の権限種別が
--    無いことを目視でも確認する）
select c.relname as table_name,
       case when a.grantee = 0 then 'PUBLIC'
            else pg_get_userbyid(a.grantee) end as grantee_name,
       pg_get_userbyid(a.grantor) as grantor_name,
       a.privilege_type,
       a.is_grantable
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
cross join lateral aclexplode(c.relacl) a
where n.nspname = 'public'
  and c.relkind = 'r'
  and c.relname in ('origin_owner_revoked_sessions',
                    'origin_owner_login_attempts')
order by c.relname, grantee_name, a.privilege_type;

-- 4. マイグレーション履歴の確認（必須・最終判定に含む）
--    履歴テーブルが存在し、20261225200000 の記録が無いことを
--    本スクリプト内で確認する。履歴テーブルが無い／読めない／
--    記録がある場合は最終判定が false になり適用へ進まない
--    （履歴確認を任意・別途実施にしない）。
--    実行ロールには supabase_migrations スキーマの USAGE と
--    schema_migrations テーブルの SELECT が必要である。どちらかが
--    不足すると履歴確認は unknown になり最終判定は false になる
--    （統合テスト P16/P17 で固定）。判定を通すために権限を
--    広げてはならない。既に権限を持つ実行ロールで実行できない
--    場合は、適用へ進まず停止して権限構成を確認する。
-- 存在判定はカタログ参照で行う（to_regclass は SELECT 権限不足でも
-- null になり、存在するのに「無い」と誤判定するため使わない）
select exists (select 1 from pg_class c
               join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'supabase_migrations'
                 and c.relname = 'schema_migrations'
                 and c.relkind in ('r', 'p'))
         as migration_history_table_exists;

do $history$
declare
  record_exists boolean;
begin
  if not exists (select 1 from pg_class c
                 join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'supabase_migrations'
                   and c.relname = 'schema_migrations'
                   and c.relkind in ('r', 'p')) then
    perform set_config('origin_auth.migration_history_record_exists',
                       'unknown', true);
  else
    execute 'select exists (select 1 '
            || 'from supabase_migrations.schema_migrations '
            || 'where version = $1)'
      into record_exists using '20261225200000';
    perform set_config('origin_auth.migration_history_record_exists',
                       record_exists::text, true);
  end if;
exception when others then
  perform set_config('origin_auth.migration_history_record_exists',
                     'unknown', true);
end
$history$;

select current_setting('origin_auth.migration_history_record_exists', true)
         as migration_history_record_exists;

-- 5. 関連ロールの存在と属性（アプリ接続ユーザーを含む。
--    行が無いロールは存在しない。verifySchema の前提は
--    接続ユーザーの rolbypassrls または rolsuper）
select r.rolname,
       r.rolsuper,
       r.rolbypassrls,
       r.rolinherit,
       r.rolcanlogin,
       r.rolcreaterole,
       r.rolcreatedb,
       r.rolreplication
from pg_roles r
where r.rolname in ('service_role', 'anon', 'authenticated',
                    'authenticator',
                    current_setting('origin_auth.app_user'))
order by r.rolname;

-- 6. 所属の直接レコード全件（両方向、ADMIN OPTION付きを明示）
select member.rolname as member_name,
       target.rolname as member_of_name,
       m.admin_option
from pg_auth_members m
join pg_roles member on member.oid = m.member
join pg_roles target on target.oid = m.roleid
where member.rolname in ('service_role',
                         current_setting('origin_auth.app_user'))
   or target.rolname in ('service_role',
                         current_setting('origin_auth.app_user'))
order by member_name, member_of_name;

-- 7. 接続ユーザー／service_role の所属先（間接所属まで再帰、経路付き。
--    期待値: 接続ユーザーの所属先は service_role のみ、
--    service_role の所属先は0行、経路内に ADMIN OPTION なし）
with recursive memberships(start_name, role_oid, path, admin_in_path) as (
  select me.rolname, m.roleid,
         me.rolname || ' -> ' || target.rolname, m.admin_option
  from pg_auth_members m
  join pg_roles me on me.oid = m.member
  join pg_roles target on target.oid = m.roleid
  where me.rolname in ('service_role',
                       current_setting('origin_auth.app_user'))
  union all
  select ms.start_name, m.roleid,
         ms.path || ' -> ' || target.rolname,
         ms.admin_in_path or m.admin_option
  from pg_auth_members m
  join memberships ms on m.member = ms.role_oid
  join pg_roles target on target.oid = m.roleid
  -- 循環所属でも止まるよう経路長に上限を置く
  where length(ms.path) - length(replace(ms.path, ' -> ', '')) < 64
)
select ms.start_name,
       r.rolname as reachable_role,
       ms.path,
       ms.admin_in_path
from memberships ms
join pg_roles r on r.oid = ms.role_oid
order by ms.start_name, ms.path;

-- 8. service_role／接続ユーザーへ所属しているロール（間接まで再帰。
--    期待値: 接続ユーザー自身・スーパーユーザー・
--    authenticator（ADMIN OPTIONなし）のみ。それ以外は
--    SET ROLE で失効レジストリへ到達できるため不可）
with recursive members(member_oid, path, admin_in_path) as (
  select m.member,
         member.rolname || ' -> ' || target.rolname, m.admin_option
  from pg_auth_members m
  join pg_roles member on member.oid = m.member
  join pg_roles target on target.oid = m.roleid
  where target.rolname in ('service_role',
                           current_setting('origin_auth.app_user'))
  union all
  select m.member,
         member.rolname || ' -> ' || ms.path,
         ms.admin_in_path or m.admin_option
  from pg_auth_members m
  join members ms on m.roleid = ms.member_oid
  join pg_roles member on member.oid = m.member
  where length(ms.path) - length(replace(ms.path, ' -> ', '')) < 64
)
select distinct r.rolname as member_name,
       r.rolsuper,
       ms.path,
       ms.admin_in_path
from members ms
join pg_roles r on r.oid = ms.member_oid
order by member_name, ms.path;

-- 9. 既定ACLの展開（public スキーマ／全スキーマ共通のテーブル既定。
--    新規テーブルへ PUBLIC/anon/authenticated への付与、非所有者への
--    WITH GRANT OPTION、CRUD以外の権限種別が自動付与される構成は不可。
--    行が無い場合はPostgreSQL標準の既定（所有者のみ全権限）で安全側）
select pg_get_userbyid(d.defaclrole) as creator_name,
       coalesce(n.nspname, '(all schemas)') as schema_name,
       case when a.grantee = 0 then 'PUBLIC'
            else pg_get_userbyid(a.grantee) end as grantee_name,
       pg_get_userbyid(a.grantor) as grantor_name,
       a.privilege_type,
       a.is_grantable
from pg_default_acl d
left join pg_namespace n on n.oid = d.defaclnamespace
cross join lateral aclexplode(d.defaclacl) a
where d.defaclobjtype = 'r'
  and (n.nspname = 'public' or n.nspname is null)
order by creator_name, schema_name, grantee_name, a.privilege_type;

-- 10. public スキーマ自体のACL展開（誰がテーブルを作成できるか。
--     PUBLIC/anon/authenticated に CREATE があると、想定外の
--     オブジェクト作成経路になるため記録して判断する）
select pg_get_userbyid(n.nspowner) as schema_owner_name,
       case when a.grantee = 0 then 'PUBLIC'
            else pg_get_userbyid(a.grantee) end as grantee_name,
       pg_get_userbyid(a.grantor) as grantor_name,
       a.privilege_type,
       a.is_grantable
from pg_namespace n
cross join lateral aclexplode(n.nspacl) a
where n.nspname = 'public'
order by grantee_name, a.privilege_type;

-- 11. 最終判定（1行。verifySchema のメンバーシップ判定と同条件。
--     テーブル所有者の免除は適用前は対象が無いため含めない。
--     overall が true でも適用承認ではなく、適用判断へ進めるだけ）
with recursive
params as (
  select current_setting('origin_auth.app_user') as app_user
),
outbound(start_name, role_oid, admin_in_path, depth) as (
  select me.rolname, m.roleid, m.admin_option, 1
  from pg_auth_members m
  join pg_roles me on me.oid = m.member
  cross join params p
  where me.rolname in ('service_role', p.app_user)
  union all
  select o.start_name, m.roleid, o.admin_in_path or m.admin_option,
         o.depth + 1
  from pg_auth_members m
  join outbound o on m.member = o.role_oid
  where o.depth < 16
),
inbound(member_oid, admin_in_path, depth) as (
  select m.member, m.admin_option, 1
  from pg_auth_members m
  join pg_roles target on target.oid = m.roleid
  cross join params p
  where target.rolname in ('service_role', p.app_user)
  union all
  select m.member, i.admin_in_path or m.admin_option, i.depth + 1
  from pg_auth_members m
  join inbound i on m.roleid = i.member_oid
  where i.depth < 16
),
checks as (
  select
    -- 対象2テーブルが未適用であること
    -- 同名ビュー・外部表・分割表等も名前衝突として数える（relkind不問）
    (select count(*) from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname in ('origin_owner_revoked_sessions',
                         'origin_owner_login_attempts')) = 0
      as tables_absent,
    -- 接続ユーザーが指定され、実在すること（置換忘れは false）
    -- 予約ロール名の指定（service_role等）は判定が自明に通るため拒否し、
    -- ログイン不可ロールも接続ユーザーとして拒否する
    exists (select 1 from pg_roles r, params p
            where r.rolname = p.app_user
              and r.rolcanlogin
              and p.app_user not in ('REPLACE_ME', '', 'service_role',
                                     'anon', 'authenticated',
                                     'authenticator', 'PUBLIC'))
      as app_user_specified_and_exists,
    -- service_role が実在すること
    exists (select 1 from pg_roles where rolname = 'service_role')
      as service_role_exists,
    -- 接続ユーザーが BYPASSRLS またはスーパーユーザーであること
    exists (select 1 from pg_roles r, params p
            where r.rolname = p.app_user
              and (r.rolbypassrls or r.rolsuper))
      as app_user_bypassrls_or_super,
    -- 接続ユーザーの所属先（間接含む）は service_role のみ、
    -- service_role の所属先は無いこと
    not exists (
      select 1 from outbound o
      join pg_roles r on r.oid = o.role_oid
      cross join params p
      where not (o.start_name = p.app_user
                 and r.rolname = 'service_role'))
      as outbound_memberships_allowed_only,
    -- 許可した所属でも経路内に ADMIN OPTION が無いこと
    not exists (select 1 from outbound where admin_in_path)
      as no_admin_option_outbound,
    -- 逆方向の所属は接続ユーザー自身・スーパーユーザー・
    -- authenticator（ADMIN OPTIONなし）のみであること
    not exists (
      select 1 from inbound i
      join pg_roles r on r.oid = i.member_oid
      cross join params p
      where r.rolname <> p.app_user
        and not r.rolsuper
        and not (r.rolname = 'authenticator'
                 and not i.admin_in_path))
      as inbound_memberships_allowed_only,
    -- 既定ACLで危険な自動付与が無いこと
    -- （PUBLIC/anon/authenticated への付与、非作成者への
    --   WITH GRANT OPTION、CRUD以外の権限種別）
    not exists (
      select 1
      from pg_default_acl d
      left join pg_namespace n on n.oid = d.defaclnamespace
      cross join lateral aclexplode(d.defaclacl) a
      where d.defaclobjtype = 'r'
        and (n.nspname = 'public' or n.nspname is null)
        and (a.grantee = 0
             or pg_get_userbyid(a.grantee)
                  in ('anon', 'authenticated')
             or (a.is_grantable and a.grantee <> d.defaclrole)
             or (a.grantee <> d.defaclrole
                 and a.privilege_type not in
                       ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
             -- 作成者・service_role・接続ユーザー以外の他ロールへの
             -- 自動付与は、適用後 verifySchema の付与先検査で落ちるため不可
             or (a.grantee <> d.defaclrole
                 and pg_get_userbyid(a.grantee) <> 'service_role'
                 and pg_get_userbyid(a.grantee) <>
                       (select app_user from params))))
      as default_acl_safe,
    -- public スキーマへ PUBLIC/anon/authenticated の CREATE が無いこと
    not exists (
      select 1
      from pg_namespace n
      cross join lateral aclexplode(n.nspacl) a
      where n.nspname = 'public'
        and a.privilege_type = 'CREATE'
        and (a.grantee = 0
             or pg_get_userbyid(a.grantee)
                  in ('anon', 'authenticated')))
      as public_schema_create_safe,
    -- 再帰の深さ上限16で打ち切られていないこと（打ち切り時は
    -- 深部の所属を見落とすため判定を無効化する）
    not exists (
      select 1 from outbound o
      join pg_auth_members m on m.member = o.role_oid
      where o.depth >= 16)
    and not exists (
      select 1 from inbound i
      join pg_auth_members m on m.roleid = i.member_oid
      where i.depth >= 16)
      as membership_depth_not_truncated,
    -- 履歴確認は必須: 履歴テーブルが存在し、20261225200000 の
    -- 記録が無いことを本スクリプト内で確認できた場合のみ true。
    -- テーブル無し・読取失敗（unknown）・記録ありは false
    exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'supabase_migrations'
              and c.relname = 'schema_migrations'
              and c.relkind in ('r', 'p'))
      as migration_history_table_exists,
    current_setting('origin_auth.migration_history_record_exists', true)
      = 'false'
      as migration_history_record_absent,
    -- プロジェクト識別（M-01）: DB名単独では識別できないため、
    -- 第1段階で記録した指紋（DB名＋クラスタ一意の
    -- system_identifier）との完全一致を必須とする。置換忘れ・
    -- 別プロジェクトは false。指紋読取不能はここへ到達する前に
    -- 例外で停止する（M-05。unknown 判定は防御として残す）
    (current_setting('origin_auth.expected_db', true)
       = current_database()
     and current_setting('origin_auth.actual_system_id', true)
           is not null
     and current_setting('origin_auth.actual_system_id', true)
           <> 'unknown'
     and current_setting('origin_auth.expected_system_id', true)
           = current_setting('origin_auth.actual_system_id', true))
      as project_identified,
    current_database() as actual_database_name,
    current_setting('origin_auth.actual_system_id', true)
      as actual_system_identifier
)
select *,
       (project_identified
        and tables_absent
        and app_user_specified_and_exists
        and service_role_exists
        and app_user_bypassrls_or_super
        and outbound_memberships_allowed_only
        and no_admin_option_outbound
        and inbound_memberships_allowed_only
        and default_acl_safe
        and public_schema_create_safe
        and membership_depth_not_truncated
        and migration_history_table_exists
        and migration_history_record_absent)
         as overall_ready_for_apply_decision
from checks;

rollback;


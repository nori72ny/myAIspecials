-- 本物認証 ロールバックSQL（2026-12-29、外部9.27 M-02対応）
-- 対象: supabase/migrations/20261225200000_origin_owner_session_store.sql
-- 前提（実行前に必ず確認）:
--   1. ORIGIN_OWNER_AUTH_ENABLED が未設定または 'true' 以外（認証OFF）であること。
--      認証ONのまま実行すると全セッション失効・ログイン試行記録消失になる。
--   2. 画面ボタン承認・SOLA interop新規発行が無効化済み（503）であること。
--   3. 実行は所有者ロールのみ。anon/authenticated/service_role では実行しない。
-- 既定は ROLLBACK（ドライラン）。実際に戻すときだけ末尾を COMMIT に変える。
-- 実DB未適用の現時点では実行対象が存在せず、DOブロックで停止する（fail-closed）。
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

-- 実測記録: 実行日時・実行ロール種別・下記件数・所要時間・例外有無のみ。
-- 行内容・ハッシュ・秘密値は記録しない（2026-12-29、外部9.28 P1対応）。
select clock_timestamp() as rollback_started_at, current_user as executor_role;

do $$
declare
  revoked_exists boolean := to_regclass('public.origin_owner_revoked_sessions') is not null;
  attempts_exists boolean := to_regclass('public.origin_owner_login_attempts') is not null;
begin
  if not revoked_exists and not attempts_exists then
    raise exception 'rollback target tables do not exist (migration not applied); stopping';
  end if;
  if revoked_exists <> attempts_exists then
    raise exception 'partial state: only one rollback target table exists; stopping for decision';
  end if;
end $$;

-- 戻す前に件数だけ記録する（内容・ハッシュは出力しない）
select
  (select count(*) from public.origin_owner_revoked_sessions) as revoked_rows,
  (select count(*) from public.origin_owner_login_attempts) as attempt_rows;

drop table if exists public.origin_owner_login_attempts;
drop table if exists public.origin_owner_revoked_sessions;

-- 履歴レコードは消さない（適用・切り戻しの監査証跡として残す）。
-- 再適用時は事前確認SQL（OWNER_AUTH_REAL_DB_PRECHECK_2026-12-28.sql）が
-- 履歴記録ありで overall=false になるため、再適用判断を別途行うこと。

select
  to_regclass('public.origin_owner_revoked_sessions') is null as revoked_dropped,
  to_regclass('public.origin_owner_login_attempts') is null as attempts_dropped,
  clock_timestamp() as rollback_finished_at;
-- ドライラン（ROLLBACK）後は件数を再確認し、ドライラン前と一致することを
-- 実測記録へ残す。実切り戻し（COMMIT）後は status・発行口2件503・
-- health ok・通常質問200 を確認してから完了とする。

rollback; -- ドライラン。実切り戻し時のみ commit; に変更する

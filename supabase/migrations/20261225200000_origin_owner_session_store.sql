-- 本物認証（所有者セッション）の共有ストア。
-- 保存するのは sid のSHA-256ハッシュと期限、ログイン試行キーのハッシュと回数のみ。
-- パスフレーズ・Cookie値・IPアドレス平文は保存しない。サーバー専用（service_roleのみ）。
create table if not exists public.origin_owner_revoked_sessions (
  sid_hash text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint origin_owner_revoked_sid_hash_format check (sid_hash ~ '^[0-9a-f]{64}$')
);

create index if not exists origin_owner_revoked_expires_idx
  on public.origin_owner_revoked_sessions (expires_at);

create table if not exists public.origin_owner_login_attempts (
  key_hash text not null,
  window_start timestamptz not null,
  attempt_count integer not null default 1,
  primary key (key_hash, window_start),
  constraint origin_owner_login_attempts_key_format check (key_hash ~ '^[0-9a-f]{64}$'),
  constraint origin_owner_login_attempts_count_positive check (attempt_count >= 1)
);

alter table public.origin_owner_revoked_sessions enable row level security;
revoke all on table public.origin_owner_revoked_sessions from public;
revoke all on table public.origin_owner_revoked_sessions from anon;
revoke all on table public.origin_owner_revoked_sessions from authenticated;
grant select, insert, update, delete on table public.origin_owner_revoked_sessions to service_role;

alter table public.origin_owner_login_attempts enable row level security;
revoke all on table public.origin_owner_login_attempts from public;
revoke all on table public.origin_owner_login_attempts from anon;
revoke all on table public.origin_owner_login_attempts from authenticated;
grant select, insert, update, delete on table public.origin_owner_login_attempts to service_role;

comment on table public.origin_owner_revoked_sessions is
  'Server-only revoked owner-session sid hashes with expiry. Never delete before expiry.';
comment on table public.origin_owner_login_attempts is
  'Server-only hashed login-attempt counters per fixed window.';

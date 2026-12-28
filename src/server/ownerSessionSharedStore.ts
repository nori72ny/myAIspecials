import { Pool } from "pg";

/**
 * 本物認証の共有ストア（失効レジストリ＋ログイン試行レート制限）。
 * サーバーレスの複数インスタンス間で共有するため、既存の無料Postgres基盤
 * （MCP接続ストアと同じ POSTGRES_URL / DATABASE_URL / SUPABASE_DB_URL）を
 * 使う。新規課金・新規サービス追加はない。テーブルは
 * supabase/migrations/20261225200000_origin_owner_session_store.sql。
 * 保存するのは sid のSHA-256ハッシュと期限、試行キーのハッシュと回数のみ。
 * パスフレーズ・Cookie値・IPアドレス平文は保存しない。
 * ストア障害時は例外を投げ、呼び出し側が503で fail-closed にする。
 */
export interface OwnerSessionSharedStore {
  readonly kind: "postgres" | "memory";
  /** sidハッシュを期限まで失効登録する。期限前の削除はしない。 */
  revoke(sidHash: string, expiresAtMs: number): Promise<void>;
  isRevoked(sidHash: string, nowMs: number): Promise<boolean>;
  /** 原子的に1回数え、上限以内なら true。超過なら false。 */
  hitLoginAttempt(keyHash: string, limit: number, windowMs: number, nowMs: number): Promise<boolean>;
  /**
   * マイグレーション適用済みかを実DBで確認する。2テーブル存在＋RLS有効
   * だけでなく、必須カラム名・型、主キー・CHECK制約、期限インデックス、
   * service_roleと接続ユーザーの select/insert/update/delete 権限、
   * 接続ユーザーの BYPASSRLS（RLS有効・ポリシー0件では迂回権限が無いと
   * 失効行が読めず未失効と誤認するため必須）、ロールメンバーシップ
   * （接続ユーザーの所属は service_role のみ許可、service_role の所属は
   * なし、service_role／接続ユーザーへの想定外ロールの所属なし）、
   * 想定外の追加定義
   * （インデックス・制約・トリガー・他ロールへの権限）の不存在まで
   * 検証し、いずれか欠ければ false（呼び出し側が503で自動防止する）。
   */
  verifySchema(): Promise<boolean>;
}

export interface OwnerSqlExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
}

const SID_HASH = /^[0-9a-f]{64}$/;
const KEY_HASH = /^[0-9a-f]{64}$/;

export class PostgresOwnerSessionStore implements OwnerSessionSharedStore {
  readonly kind = "postgres" as const;
  constructor(private readonly database: OwnerSqlExecutor) {}

  async verifySchema(): Promise<boolean> {
    // 成功をキャッシュしない。RLS無効化・権限剥奪・カラム変更が起きたら
    // 次の確認で即座に false になり、503で自動停止する。
    try {
      const result = await this.database.query<{ ready: boolean }>(
        `select (
           (select count(*) from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')
              and c.relkind = 'r' and c.relrowsecurity) = 2
           and (select count(*) from information_schema.columns
            where table_schema = 'public' and (table_name, column_name, data_type) in (
              ('origin_owner_revoked_sessions', 'sid_hash', 'text'),
              ('origin_owner_revoked_sessions', 'expires_at', 'timestamp with time zone'),
              ('origin_owner_revoked_sessions', 'created_at', 'timestamp with time zone'),
              ('origin_owner_login_attempts', 'key_hash', 'text'),
              ('origin_owner_login_attempts', 'window_start', 'timestamp with time zone'),
              ('origin_owner_login_attempts', 'attempt_count', 'integer'))) = 6
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'p'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 2
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'c'
              and con.conname in ('origin_owner_revoked_sid_hash_format',
                'origin_owner_login_attempts_key_format',
                'origin_owner_login_attempts_count_positive')) = 3
           and exists (select 1 from pg_indexes
            where schemaname = 'public'
              and indexname = 'origin_owner_revoked_expires_idx'
              and tablename = 'origin_owner_revoked_sessions')
           -- 実定義検証: 同名でも中身が違うスキーマを通さない。
           and (select count(*) from information_schema.columns
            where table_schema = 'public' and is_nullable = 'NO' and (table_name, column_name) in (
              ('origin_owner_revoked_sessions', 'sid_hash'),
              ('origin_owner_revoked_sessions', 'expires_at'),
              ('origin_owner_revoked_sessions', 'created_at'),
              ('origin_owner_login_attempts', 'key_hash'),
              ('origin_owner_login_attempts', 'window_start'),
              ('origin_owner_login_attempts', 'attempt_count'))) = 6
           -- デフォルトは部分一致でなく完全一致（DEFAULT 10 等の改変を通さない）。
           and (select count(*) from information_schema.columns
            where table_schema = 'public' and (
              (table_name = 'origin_owner_revoked_sessions' and column_name = 'created_at'
                and column_default = 'now()')
              or (table_name = 'origin_owner_login_attempts' and column_name = 'attempt_count'
                and column_default = '1'))) = 2
           and (select count(*) from information_schema.columns
            where table_schema = 'public'
              and table_name in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 6
           and (select count(*) from information_schema.columns
            where table_schema = 'public' and column_default is not null
              and table_name in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 2
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'c'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 3
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'p' and (
              (c.relname = 'origin_owner_revoked_sessions'
                and pg_get_constraintdef(con.oid) = 'PRIMARY KEY (sid_hash)')
              or (c.relname = 'origin_owner_login_attempts'
                and pg_get_constraintdef(con.oid) = 'PRIMARY KEY (key_hash, window_start)'))) = 2
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'c' and (
              -- CHECK定義は完全一致（OR true 等の弱体化を通さない）。
              (con.conname = 'origin_owner_revoked_sid_hash_format'
                and c.relname = 'origin_owner_revoked_sessions'
                and pg_get_constraintdef(con.oid) = 'CHECK ((sid_hash ~ ''^[0-9a-f]{64}$''::text))')
              or (con.conname = 'origin_owner_login_attempts_key_format'
                and c.relname = 'origin_owner_login_attempts'
                and pg_get_constraintdef(con.oid) = 'CHECK ((key_hash ~ ''^[0-9a-f]{64}$''::text))')
              or (con.conname = 'origin_owner_login_attempts_count_positive'
                and c.relname = 'origin_owner_login_attempts'
                and pg_get_constraintdef(con.oid) = 'CHECK ((attempt_count >= 1))'))) = 3
           and exists (select 1 from pg_index i
            join pg_class ic on ic.oid = i.indexrelid
            join pg_class tc on tc.oid = i.indrelid
            join pg_namespace n on n.oid = tc.relnamespace
            where n.nspname = 'public'
              and ic.relname = 'origin_owner_revoked_expires_idx'
              and tc.relname = 'origin_owner_revoked_sessions'
              and i.indisvalid and i.indisready and not i.indisunique
              and i.indpred is null
              and pg_get_indexdef(i.indexrelid) =
                'CREATE INDEX origin_owner_revoked_expires_idx ON public.origin_owner_revoked_sessions USING btree (expires_at)')
           and (select count(*) from pg_policies
            where schemaname = 'public'
              and tablename in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 0
           -- BYPASSRLS必須: RLS有効・ポリシー0件では、迂回権限の無い
           -- 接続ユーザーはCRUD権限があっても失効行をSELECTできず0件となり、
           -- 失効済みセッションを未失効と誤認する。スーパーユーザーは
           -- RLSを常に迂回するため同等として扱う。属性はロール継承では
           -- 付与されないため current_user 自身を検査する。
           and exists (select 1 from pg_roles
            where rolname = current_user and (rolbypassrls or rolsuper))
           -- ロールメンバーシップ検査（許可リスト方式）。
           -- 接続ユーザーが想定外ロールに所属していると、継承（INHERIT）
           -- または SET ROLE でそのロールの権限を使え、付与先・権限種別の
           -- ホワイトリスト検査を迂回できる。間接所属も含め再帰で辿り、
           -- 接続ユーザーの所属先は service_role のみを許可する。
           -- service_role 自身の所属先は一切許可しない（接続ユーザーが
           -- service_role 経由で間接所属する経路も同時に閉じる）。
           -- スーパーユーザーの暗黙の全所属には依存せず、pg_auth_members の
           -- 実レコードだけを見る。実DBで接続ユーザーが anon/authenticated
           -- 等へ所属している構成（プラットフォーム管理者ロールでの接続等）
           -- では false になり503で停止する。その場合は所属が
           -- service_role のみの専用接続ロールを用意するのが前提。
           and not exists (
             with recursive memberships(start_name, role_oid) as (
               select me.rolname, m.roleid
               from pg_auth_members m
               join pg_roles me on me.oid = m.member
               where me.rolname = current_user or me.rolname = 'service_role'
               union
               select ms.start_name, m.roleid
               from pg_auth_members m
               join memberships ms on m.member = ms.role_oid
             )
             select 1 from memberships ms
             join pg_roles r on r.oid = ms.role_oid
             where not (ms.start_name = current_user and r.rolname = 'service_role'))
           -- 許可した所属でも ADMIN OPTION 付きは通さない。接続ユーザーや
           -- service_role が service_role を第三者へ再付与できれば、
           -- 下の「想定外ロールの所属なし」の保証が検査後に崩れる。
           and not exists (select 1 from pg_auth_members m
            join pg_roles me on me.oid = m.member
            where (me.rolname = current_user or me.rolname = 'service_role')
              and m.admin_option)
           -- 逆方向: service_role／接続ユーザーへ想定外ロールが所属して
           -- いると、そのロールが SET ROLE で失効レジストリを読み書き
           -- できる（例: anon が service_role に所属）。間接所属も含め
           -- 再帰で辿る。免除は、接続ユーザー自身（service_role への
           -- 所属を許可したため）、スーパーユーザーとテーブル所有者
           -- （どちらも元々DB・テーブルを支配できるため所属で増える
           -- 権限がない）、および authenticator（Supabase の PostgREST
           -- ログインロールで、設計上 service_role へ SET ROLE できる。
           -- ただし ADMIN OPTION 付きの場合は免除しない）のみ。
           and not exists (
             with recursive members(member_oid, admin_option) as (
               select m.member, m.admin_option
               from pg_auth_members m
               join pg_roles target on target.oid = m.roleid
               where target.rolname = 'service_role' or target.rolname = current_user
               union
               select m.member, m.admin_option
               from pg_auth_members m
               join members ms on m.roleid = ms.member_oid
             )
             select 1 from members ms
             join pg_roles r on r.oid = ms.member_oid
             where r.rolname <> current_user
               and not r.rolsuper
               and r.oid not in (select c.relowner from pg_class c
                 join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public'
                   and c.relname in ('origin_owner_revoked_sessions',
                     'origin_owner_login_attempts'))
               and not (r.rolname = 'authenticator' and not ms.admin_option))
           -- 想定外の追加定義の不存在（完全一致の範囲を閉じる）。
           -- インデックス総数: 主キー2件＋期限インデックス1件のみ。
           and (select count(*) from pg_index i
            join pg_class tc on tc.oid = i.indrelid
            join pg_namespace n on n.oid = tc.relnamespace
            where n.nspname = 'public'
              and tc.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 3
           -- 制約総数: 主キー2件＋CHECK3件のみ（UNIQUE/FK等の追加を通さない）。
           -- PostgreSQL 18 では NOT NULL 制約も pg_constraint（contype 'n'）に
           -- 載るため、それは除いて数え、'n' 自体は必須6カラム分（0件または
           -- 6件）だけを許す。NOT NULL の有無は上の is_nullable 検査が正。
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype <> 'n'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 5
           and (select count(*) from pg_constraint con
            join pg_class c on c.oid = con.conrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and con.contype = 'n'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) in (0, 6)
           -- 利用者トリガー・ルールの追加を通さない（内部制約トリガーは除く）。
           and (select count(*) from pg_trigger tr
            join pg_class c on c.oid = tr.tgrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and not tr.tgisinternal
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 0
           and (select count(*) from pg_rewrite rw
            join pg_class c on c.oid = rw.ev_class
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 0
           -- 権限付与先は所有者・service_role・接続ユーザー自身のみ。
           -- 他ロールへの付与（列単位の付与含む）を通さない。
           and not exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            cross join lateral aclexplode(c.relacl) acl
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')
              and acl.grantee <> c.relowner
              and acl.grantee not in (select oid from pg_roles
                where rolname = 'service_role' or rolname = current_user))
           -- 非所有者への WITH GRANT OPTION を通さない。検査時点の付与先が
           -- 想定どおりでも、再付与できれば検査後に anon 等へ広げられ、
           -- 付与先ホワイトリストの保証が崩れる。所有者は本来すべての
           -- 権限を再付与できるため免除する（relacl が実体化した所有者
           -- エントリは is_grantable=true になる）。列単位の grant option は
           -- 下の attacl 件数0検査で閉じている。
           and not exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            cross join lateral aclexplode(c.relacl) acl
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')
              and acl.grantee <> c.relowner
              and acl.is_grantable)
           -- 非所有者の権限種別は CRUD のみ（TRUNCATE/REFERENCES/TRIGGER/
           -- MAINTAIN 等の余分を通さない）。CRUD が揃っていることは下の
           -- has_table_privilege 検査が担い、ここは余分がないことだけを足す。
           and not exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            cross join lateral aclexplode(c.relacl) acl
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')
              and acl.grantee <> c.relowner
              and acl.privilege_type not in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
           and (select count(*) from pg_attribute a
            join pg_class c on c.oid = a.attrelid
            join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and a.attacl is not null
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')) = 0
           and not exists (select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            cross join lateral aclexplode(c.relacl) acl
            where n.nspname = 'public'
              and c.relname in ('origin_owner_revoked_sessions', 'origin_owner_login_attempts')
              and (acl.grantee = 0
                or acl.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated'))))
           and case when exists (select 1 from pg_roles where rolname = 'service_role')
             then has_table_privilege('service_role', 'public.origin_owner_revoked_sessions', 'select')
              and has_table_privilege('service_role', 'public.origin_owner_revoked_sessions', 'insert')
              and has_table_privilege('service_role', 'public.origin_owner_revoked_sessions', 'update')
              and has_table_privilege('service_role', 'public.origin_owner_revoked_sessions', 'delete')
              and has_table_privilege('service_role', 'public.origin_owner_login_attempts', 'select')
              and has_table_privilege('service_role', 'public.origin_owner_login_attempts', 'insert')
              and has_table_privilege('service_role', 'public.origin_owner_login_attempts', 'update')
              and has_table_privilege('service_role', 'public.origin_owner_login_attempts', 'delete')
             else false end
           and has_table_privilege(current_user, 'public.origin_owner_revoked_sessions', 'select')
           and has_table_privilege(current_user, 'public.origin_owner_revoked_sessions', 'insert')
           and has_table_privilege(current_user, 'public.origin_owner_revoked_sessions', 'update')
           and has_table_privilege(current_user, 'public.origin_owner_revoked_sessions', 'delete')
           and has_table_privilege(current_user, 'public.origin_owner_login_attempts', 'select')
           and has_table_privilege(current_user, 'public.origin_owner_login_attempts', 'insert')
           and has_table_privilege(current_user, 'public.origin_owner_login_attempts', 'update')
           and has_table_privilege(current_user, 'public.origin_owner_login_attempts', 'delete')
         ) as ready`,
      );
      return result.rows[0]?.ready === true;
    } catch {
      return false;
    }
  }

  async revoke(sidHash: string, expiresAtMs: number): Promise<void> {
    if (!SID_HASH.test(sidHash) || !Number.isFinite(expiresAtMs)) throw new Error("OWNER_STORE_INVALID");
    try {
      // 期限切れ行だけ掃除し、未期限の失効情報は容量都合で削除しない。
      await this.database.query(
        "delete from public.origin_owner_revoked_sessions where expires_at <= now()",
      );
      await this.database.query(
        `insert into public.origin_owner_revoked_sessions (sid_hash, expires_at)
         values ($1, $2::timestamptz)
         on conflict (sid_hash) do update set expires_at = greatest(public.origin_owner_revoked_sessions.expires_at, excluded.expires_at)`,
        [sidHash, new Date(expiresAtMs).toISOString()],
      );
    } catch {
      throw new Error("OWNER_STORE_UNAVAILABLE");
    }
  }

  async isRevoked(sidHash: string, nowMs: number): Promise<boolean> {
    if (!SID_HASH.test(sidHash)) return true; // 形式不正は fail-closed
    try {
      const result = await this.database.query<{ sid_hash: string }>(
        `select sid_hash from public.origin_owner_revoked_sessions
         where sid_hash = $1 and expires_at > $2::timestamptz limit 1`,
        [sidHash, new Date(nowMs).toISOString()],
      );
      return result.rows.length > 0;
    } catch {
      throw new Error("OWNER_STORE_UNAVAILABLE");
    }
  }

  async hitLoginAttempt(keyHash: string, limit: number, windowMs: number, nowMs: number): Promise<boolean> {
    if (!KEY_HASH.test(keyHash) || !Number.isSafeInteger(limit) || limit < 1) throw new Error("OWNER_STORE_INVALID");
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    try {
      // 蓄積対策: 期限切れ試行行だけを上限付きで掃除する（失効情報は触らない）。
      // 掃除失敗は下のcatchで503（fail-closed）になる。
      await this.database.query(
        `delete from public.origin_owner_login_attempts
         where ctid in (
           select ctid from public.origin_owner_login_attempts
           where window_start < $1::timestamptz
           limit 500
         )`,
        [new Date(windowStart).toISOString()],
      );
      const result = await this.database.query<{ attempt_count: number }>(
        `insert into public.origin_owner_login_attempts (key_hash, window_start, attempt_count)
         values ($1, $2::timestamptz, 1)
         on conflict (key_hash, window_start)
         do update set attempt_count = public.origin_owner_login_attempts.attempt_count + 1
         returning attempt_count`,
        [keyHash, new Date(windowStart).toISOString()],
      );
      const count = Number(result.rows[0]?.attempt_count);
      if (!Number.isSafeInteger(count) || count < 1) throw new Error("OWNER_STORE_UNAVAILABLE");
      return count <= limit;
    } catch (error) {
      if (error instanceof Error && error.message === "OWNER_STORE_UNAVAILABLE") throw error;
      throw new Error("OWNER_STORE_UNAVAILABLE");
    }
  }
}

/** テスト・単一インスタンス用。複数ルーターへ同一実体を渡すと共有を再現できる。 */
export class InMemoryOwnerSessionStore implements OwnerSessionSharedStore {
  readonly kind = "memory" as const;
  async verifySchema(): Promise<boolean> { return false; }
  private revoked = new Map<string, number>();
  private attempts = new Map<string, number>();
  async revoke(sidHash: string, expiresAtMs: number): Promise<void> {
    const current = this.revoked.get(sidHash);
    this.revoked.set(sidHash, current === undefined ? expiresAtMs : Math.max(current, expiresAtMs));
  }
  async isRevoked(sidHash: string, nowMs: number): Promise<boolean> {
    const exp = this.revoked.get(sidHash);
    return exp !== undefined && exp > nowMs;
  }
  async hitLoginAttempt(keyHash: string, limit: number, windowMs: number, nowMs: number): Promise<boolean> {
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    const key = `${keyHash}:${windowStart}`;
    const count = (this.attempts.get(key) ?? 0) + 1;
    this.attempts.set(key, count);
    return count <= limit;
  }
}

function resolveDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  for (const name of ["POSTGRES_URL", "DATABASE_URL", "SUPABASE_DB_URL"] as const) {
    const value = env[name]?.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if ((url.protocol === "postgres:" || url.protocol === "postgresql:") && url.hostname) return value;
    } catch { /* 次の候補へ */ }
  }
  return undefined;
}

/** DB接続が構成済みなら共有ストアを返す。未構成なら undefined（呼び出し側で判断）。 */
export function createOwnerSessionStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PostgresOwnerSessionStore | undefined {
  const connectionString = resolveDatabaseUrl(env);
  if (!connectionString) return undefined;
  const pool = new Pool({
    connectionString, max: 2, idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 3_000, allowExitOnIdle: true,
  });
  return new PostgresOwnerSessionStore(pool);
}

/** 必須化段階で共有ストアを必須にするスイッチ。正確な 'true' のみ有効。 */
export function ownerSharedStoreRequired(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_OWNER_AUTH_REQUIRE_SHARED_STORE === "true";
}

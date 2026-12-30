import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { Pool } from 'pg';
import { PostgresOwnerSessionStore } from '../src/server/ownerSessionSharedStore.js';

// Disposable loopback service only (CI postgres-concurrency). Never uses
// production credentials, never applies the migration to a real database.
const rawUrl = process.env.ORIGIN_CODING_TEST_POSTGRES_URL;
assert.ok(rawUrl, 'A disposable ORIGIN_CODING_TEST_POSTGRES_URL is required');
const testUrl = new URL(rawUrl);
assert.ok(['postgres:', 'postgresql:'].includes(testUrl.protocol));
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(testUrl.hostname), 'Only a loopback test service is allowed');
assert.equal(testUrl.pathname, '/origin_coding_test');
assert.equal(testUrl.search, '', 'Connection query overrides are not allowed');
const databaseName = `origin_owner_auth_test_${randomBytes(8).toString('hex')}`;
const admin = new Pool({ connectionString: rawUrl, max: 1, connectionTimeoutMillis: 10000 });
testUrl.pathname = `/${databaseName}`;
const poolA = new Pool({ connectionString: testUrl.toString(), max: 4, connectionTimeoutMillis: 10000 });
const poolB = new Pool({ connectionString: testUrl.toString(), max: 4, connectionTimeoutMillis: 10000 });
const storeA = new PostgresOwnerSessionStore(poolA);
const storeB = new PostgresOwnerSessionStore(poolB);
const SID = 'a'.repeat(64);
const KEY = 'b'.repeat(64);
let createdDatabase = false;

before(async () => {
  await admin.query(`create database "${databaseName}"`);
  createdDatabase = true;
  // Roles the migration grants/revokes. Cluster-wide, but this service is
  // a disposable CI container; create only when absent.
  for (const role of ['service_role', 'anon', 'authenticated']) {
    await admin.query(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} nologin; end if; end $$`,
    );
  }
});

after(async () => {
  await poolA.end();
  await poolB.end();
  if (createdDatabase) {
    await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [databaseName]);
    await admin.query(`drop database if exists "${databaseName}"`);
  }
  await admin.end();
});

describe('owner session store on real Postgres', () => {
  it('unapplied schema fails closed, applied schema verifies', async () => {
    assert.equal(await storeA.verifySchema(), false);
    const sql = await readFile(
      new URL('../supabase/migrations/20261225200000_origin_owner_session_store.sql', import.meta.url),
      'utf8',
    );
    await poolA.query(sql);
    assert.equal(await storeA.verifySchema(), true);
    assert.equal(await storeB.verifySchema(), true);
  });

  it('revocation is shared across instances until expiry', async () => {
    const now = Date.now();
    await storeA.revoke(SID, now + 60_000);
    assert.equal(await storeB.isRevoked(SID, now), true);
    assert.equal(await storeB.isRevoked(SID, now + 61_000), false);
    assert.equal(await storeB.isRevoked('c'.repeat(64), now), false);
  });

  it('concurrent login attempts count atomically up to the limit', async () => {
    const now = Date.now();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => storeA.hitLoginAttempt(KEY, 10, 60_000, now)),
    );
    assert.equal(results.filter(Boolean).length, 10);
    assert.equal(results.filter((r) => !r).length, 2);
  });

  it('RLS disable or privilege loss makes verifySchema false immediately', async () => {
    await poolA.query('alter table public.origin_owner_login_attempts disable row level security');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('alter table public.origin_owner_login_attempts enable row level security');
    assert.equal(await storeA.verifySchema(), true);
    await poolA.query('revoke delete on table public.origin_owner_revoked_sessions from service_role');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('grant delete on table public.origin_owner_revoked_sessions to service_role');
    assert.equal(await storeA.verifySchema(), true);
  });

  it('tampered definitions make verifySchema false (policy, NOT NULL, index, check)', async () => {
    // 想定外の許可ポリシー追加
    await poolA.query(
      'create policy tamper_allow on public.origin_owner_revoked_sessions for select using (true)',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('drop policy tamper_allow on public.origin_owner_revoked_sessions');
    assert.equal(await storeA.verifySchema(), true);
    // NOT NULL 剥がし
    await poolA.query('alter table public.origin_owner_login_attempts alter column attempt_count drop not null');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('alter table public.origin_owner_login_attempts alter column attempt_count set not null');
    assert.equal(await storeA.verifySchema(), true);
    // 同名インデックスの定義改変（対象カラム違い）
    await poolA.query('drop index public.origin_owner_revoked_expires_idx');
    await poolA.query(
      'create index origin_owner_revoked_expires_idx on public.origin_owner_revoked_sessions (created_at)',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('drop index public.origin_owner_revoked_expires_idx');
    await poolA.query(
      'create index origin_owner_revoked_expires_idx on public.origin_owner_revoked_sessions (expires_at)',
    );
    assert.equal(await storeA.verifySchema(), true);
    // 同名CHECK制約の中身改変（形式チェック無効化）
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions drop constraint origin_owner_revoked_sid_hash_format',
    );
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions add constraint origin_owner_revoked_sid_hash_format check (true)',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions drop constraint origin_owner_revoked_sid_hash_format',
    );
    await poolA.query(
      "alter table public.origin_owner_revoked_sessions add constraint origin_owner_revoked_sid_hash_format check (sid_hash ~ '^[0-9a-f]{64}$')",
    );
    assert.equal(await storeA.verifySchema(), true);
    // CHECK弱体化（OR true）: 部分一致では通ってしまう改変
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions drop constraint origin_owner_revoked_sid_hash_format',
    );
    await poolA.query(
      "alter table public.origin_owner_revoked_sessions add constraint origin_owner_revoked_sid_hash_format check (sid_hash ~ '^[0-9a-f]{64}$' or true)",
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions drop constraint origin_owner_revoked_sid_hash_format',
    );
    await poolA.query(
      "alter table public.origin_owner_revoked_sessions add constraint origin_owner_revoked_sid_hash_format check (sid_hash ~ '^[0-9a-f]{64}$')",
    );
    assert.equal(await storeA.verifySchema(), true);
    // デフォルト改変（DEFAULT 10）: 前方一致では通ってしまう改変
    await poolA.query('alter table public.origin_owner_login_attempts alter column attempt_count set default 10');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('alter table public.origin_owner_login_attempts alter column attempt_count set default 1');
    assert.equal(await storeA.verifySchema(), true);
    // PUBLIC への権限付与
    await poolA.query('grant select on table public.origin_owner_login_attempts to public');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('revoke select on table public.origin_owner_login_attempts from public');
    assert.equal(await storeA.verifySchema(), true);
  });

  it('non-superuser app role with only CRUD verifies, privilege loss fails closed', async () => {
    // 実アプリ接続ユーザーを模す: 非スーパーユーザー、必要CRUDのみ。
    // RLS有効・ポリシー0件のため service_role 相当の bypassrls が前提
    // （無ければCRUD自体がRLSで拒否される）。それ以外の特権は与えない。
    const role = `owner_auth_app_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    await admin.query(`create role "${role}" login nosuperuser nocreatedb nocreaterole bypassrls password '${password}'`);
    const appUrl = new URL(testUrl.toString());
    appUrl.username = role;
    appUrl.password = password;
    const appPool = new Pool({ connectionString: appUrl.toString(), max: 2, connectionTimeoutMillis: 10000 });
    try {
      await poolA.query(`grant connect on database "${databaseName}" to "${role}"`);
      await poolA.query(`grant usage on schema public to "${role}"`);
      await poolA.query(
        `grant select, insert, update, delete on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts to "${role}"`,
      );
      const attrs = await appPool.query(
        'select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls from pg_roles where rolname = current_user',
      );
      assert.deepEqual(attrs.rows[0], {
        rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: true,
      });
      const appStore = new PostgresOwnerSessionStore(appPool);
      assert.equal(await appStore.verifySchema(), true);
      const now = Date.now();
      await appStore.revoke('d'.repeat(64), now + 60_000);
      assert.equal(await appStore.isRevoked('d'.repeat(64), now), true);
      assert.equal(await appStore.hitLoginAttempt('e'.repeat(64), 10, 60_000, now), true);
      // CRUDのいずれか剥奪で即false（呼び出し側は503）
      await poolA.query(`revoke delete on table public.origin_owner_revoked_sessions from "${role}"`);
      assert.equal(await appStore.verifySchema(), false);
      await poolA.query(`grant delete on table public.origin_owner_revoked_sessions to "${role}"`);
      assert.equal(await appStore.verifySchema(), true);
    } finally {
      await appPool.end();
      await poolA.query(
        `revoke all on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts from "${role}"`,
      ).catch(() => undefined);
      await admin.query(`drop role if exists "${role}"`).catch(() => undefined);
    }
  });

  it('connection user without BYPASSRLS fails closed (revoked rows would be invisible)', async () => {
    // RLS有効・ポリシー0件では、BYPASSRLSなしの接続ユーザーはCRUD権限が
    // あっても失効行を読めず未失効と誤認する。verifySchemaが必須条件として
    // 弾き、呼び出し側が503にすること（認証成功へ進まない）を固定する。
    const role = `owner_auth_nobypass_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    await admin.query(
      `create role "${role}" login nosuperuser nocreatedb nocreaterole nobypassrls password '${password}'`,
    );
    const appUrl = new URL(testUrl.toString());
    appUrl.username = role;
    appUrl.password = password;
    const appPool = new Pool({ connectionString: appUrl.toString(), max: 2, connectionTimeoutMillis: 10000 });
    try {
      await poolA.query(`grant connect on database "${databaseName}" to "${role}"`);
      await poolA.query(`grant usage on schema public to "${role}"`);
      await poolA.query(
        `grant select, insert, update, delete on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts to "${role}"`,
      );
      const appStore = new PostgresOwnerSessionStore(appPool);
      assert.equal(await appStore.verifySchema(), false);
      // BYPASSRLSを付けると同じ接続条件で通る（属性が決め手であること）。
      await admin.query(`alter role "${role}" bypassrls`);
      assert.equal(await appStore.verifySchema(), true);
      await admin.query(`alter role "${role}" nobypassrls`);
      assert.equal(await appStore.verifySchema(), false);
    } finally {
      await appPool.end();
      await poolA.query(
        `revoke all on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts from "${role}"`,
      ).catch(() => undefined);
      await admin.query(`drop role if exists "${role}"`).catch(() => undefined);
    }
    assert.equal(await storeA.verifySchema(), true);
  });

  it('unexpected extra definitions make verifySchema false (index, unique, grant, trigger)', async () => {
    // 想定外インデックス追加
    await poolA.query(
      'create index tamper_extra_idx on public.origin_owner_login_attempts (attempt_count)',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('drop index public.tamper_extra_idx');
    assert.equal(await storeA.verifySchema(), true);
    // 想定外UNIQUE制約追加
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions add constraint tamper_unique unique (sid_hash, expires_at)',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query(
      'alter table public.origin_owner_revoked_sessions drop constraint tamper_unique',
    );
    assert.equal(await storeA.verifySchema(), true);
    // 他ロールへの権限付与
    const grantee = `owner_auth_grantee_${randomBytes(6).toString('hex')}`;
    await admin.query(`create role "${grantee}" nologin`);
    try {
      await poolA.query(`grant select on table public.origin_owner_login_attempts to "${grantee}"`);
      assert.equal(await storeA.verifySchema(), false);
      await poolA.query(`revoke select on table public.origin_owner_login_attempts from "${grantee}"`);
      assert.equal(await storeA.verifySchema(), true);
    } finally {
      await admin.query(`drop role if exists "${grantee}"`).catch(() => undefined);
    }
    // 想定外トリガー追加
    await poolA.query(
      'create function public.owner_auth_tamper_fn() returns trigger language plpgsql as $$ begin return new; end $$',
    );
    await poolA.query(
      'create trigger tamper_trigger before insert on public.origin_owner_login_attempts for each row execute function public.owner_auth_tamper_fn()',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('drop trigger tamper_trigger on public.origin_owner_login_attempts');
    await poolA.query('drop function public.owner_auth_tamper_fn()');
    assert.equal(await storeA.verifySchema(), true);
  });

  it('grant option and extra privilege types make verifySchema false', async () => {
    // T1: service_role への WITH GRANT OPTION（再付与で付与先保証が崩れる）
    await poolA.query(
      'grant select on table public.origin_owner_revoked_sessions to service_role with grant option',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query(
      'revoke grant option for select on table public.origin_owner_revoked_sessions from service_role',
    );
    assert.equal(await storeA.verifySchema(), true);
    // T3: 非所有者への想定外権限種別（TRUNCATE。MAINTAIN は PG17+ のため
    // 述語のホワイトリストで閉じる旨を証拠に明記し、ここでは代表させる）
    await poolA.query('grant truncate on table public.origin_owner_login_attempts to service_role');
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query('revoke truncate on table public.origin_owner_login_attempts from service_role');
    assert.equal(await storeA.verifySchema(), true);
    // T4: 所有者自身への付与実体化は免除（誤検出の回帰固定）。
    // 試験プールの接続ユーザーはマイグレーション実行者＝所有者。
    const owner = await poolA.query(
      `select c.relowner::regrole::text as owner, current_user as me
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'origin_owner_revoked_sessions'`,
    );
    assert.equal(owner.rows[0].owner, owner.rows[0].me);
    await poolA.query(
      'grant select on table public.origin_owner_revoked_sessions to current_user with grant option',
    );
    assert.equal(await storeA.verifySchema(), true);
    await poolA.query(
      'revoke grant option for select on table public.origin_owner_revoked_sessions from current_user',
    );
    assert.equal(await storeA.verifySchema(), true);
    // T5: 列単位の grant option（既存 attacl 検査で閉じていることの固定）
    await poolA.query(
      'grant select (sid_hash) on table public.origin_owner_revoked_sessions to service_role with grant option',
    );
    assert.equal(await storeA.verifySchema(), false);
    await poolA.query(
      'revoke select (sid_hash) on table public.origin_owner_revoked_sessions from service_role',
    );
    assert.equal(await storeA.verifySchema(), true);
  });

  it('grant option on the app connection role fails closed', async () => {
    // T2: 実アプリ接続ロール自身への WITH GRANT OPTION
    const role = `owner_auth_grantopt_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    await admin.query(
      `create role "${role}" login nosuperuser nocreatedb nocreaterole bypassrls password '${password}'`,
    );
    const appUrl = new URL(testUrl.toString());
    appUrl.username = role;
    appUrl.password = password;
    const appPool = new Pool({ connectionString: appUrl.toString(), max: 2, connectionTimeoutMillis: 10000 });
    try {
      await poolA.query(`grant connect on database "${databaseName}" to "${role}"`);
      await poolA.query(`grant usage on schema public to "${role}"`);
      await poolA.query(
        `grant select, insert, update, delete on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts to "${role}"`,
      );
      const appStore = new PostgresOwnerSessionStore(appPool);
      assert.equal(await appStore.verifySchema(), true);
      await poolA.query(
        `grant update on table public.origin_owner_login_attempts to "${role}" with grant option`,
      );
      assert.equal(await appStore.verifySchema(), false);
      await poolA.query(
        `revoke grant option for update on table public.origin_owner_login_attempts from "${role}"`,
      );
      assert.equal(await appStore.verifySchema(), true);
    } finally {
      await appPool.end();
      await poolA.query(
        `revoke all on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts from "${role}"`,
      ).catch(() => undefined);
      await admin.query(`drop role if exists "${role}"`).catch(() => undefined);
    }
    assert.equal(await storeA.verifySchema(), true);
  });

  it('role memberships outside the allowlist fail closed', async () => {
    // 最小権限の実アプリ接続ロール（所属なし）は通ることから始める。
    const role = `owner_auth_member_${randomBytes(6).toString('hex')}`;
    const extra = `owner_auth_extra_${randomBytes(6).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    await admin.query(
      `create role "${role}" login nosuperuser nocreatedb nocreaterole bypassrls password '${password}'`,
    );
    await admin.query(`create role "${extra}" nologin`);
    const appUrl = new URL(testUrl.toString());
    appUrl.username = role;
    appUrl.password = password;
    const appPool = new Pool({ connectionString: appUrl.toString(), max: 2, connectionTimeoutMillis: 10000 });
    const authenticatorExisted = (await admin.query(
      "select 1 from pg_roles where rolname = 'authenticator'",
    )).rows.length > 0;
    try {
      await poolA.query(`grant connect on database "${databaseName}" to "${role}"`);
      await poolA.query(`grant usage on schema public to "${role}"`);
      await poolA.query(
        `grant select, insert, update, delete on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts to "${role}"`,
      );
      const appStore = new PostgresOwnerSessionStore(appPool);
      assert.equal(await appStore.verifySchema(), true);
      // M1: 接続ユーザーの想定外ロールへの直接所属（継承/SET ROLE の入口）
      await admin.query(`grant "${extra}" to "${role}"`);
      assert.equal(await appStore.verifySchema(), false);
      await admin.query(`revoke "${extra}" from "${role}"`);
      assert.equal(await appStore.verifySchema(), true);
      // M3: service_role への所属だけは許可リスト内（通る）
      await admin.query(`grant service_role to "${role}"`);
      assert.equal(await appStore.verifySchema(), true);
      // M2: service_role 経由の間接所属（service_role が想定外ロールへ所属）
      await admin.query(`grant "${extra}" to service_role`);
      assert.equal(await appStore.verifySchema(), false);
      await admin.query(`revoke "${extra}" from service_role`);
      assert.equal(await appStore.verifySchema(), true);
      // M6: 許可した所属でも ADMIN OPTION 付きは再付与できるため通さない
      await admin.query(`grant service_role to "${role}" with admin option`);
      assert.equal(await appStore.verifySchema(), false);
      await admin.query(`revoke admin option for service_role from "${role}"`);
      assert.equal(await appStore.verifySchema(), true);
      await admin.query(`revoke service_role from "${role}"`);
      assert.equal(await appStore.verifySchema(), true);
      // M4: anon が service_role に所属すると SET ROLE で読み書きできる
      await admin.query('grant service_role to anon');
      assert.equal(await appStore.verifySchema(), false);
      await admin.query('revoke service_role from anon');
      assert.equal(await appStore.verifySchema(), true);
      // M5: anon が接続ユーザー自身に所属する経路も通さない
      await admin.query(`grant "${role}" to anon`);
      assert.equal(await appStore.verifySchema(), false);
      await admin.query(`revoke "${role}" from anon`);
      assert.equal(await appStore.verifySchema(), true);
      // M7: authenticator（Supabase の PostgREST ログインロール）の
      // service_role 所属は設計上のため免除するが、ADMIN OPTION 付きは通さない
      if (!authenticatorExisted) await admin.query('create role authenticator nologin');
      await admin.query('grant service_role to authenticator');
      assert.equal(await appStore.verifySchema(), true);
      await admin.query('grant service_role to authenticator with admin option');
      assert.equal(await appStore.verifySchema(), false);
      await admin.query('revoke admin option for service_role from authenticator');
      assert.equal(await appStore.verifySchema(), true);
      await admin.query('revoke service_role from authenticator');
      assert.equal(await appStore.verifySchema(), true);
    } finally {
      await appPool.end();
      await admin.query(`revoke service_role from "${role}"`).catch(() => undefined);
      await admin.query(`revoke "${extra}" from "${role}"`).catch(() => undefined);
      await admin.query(`revoke "${extra}" from service_role`).catch(() => undefined);
      await admin.query('revoke service_role from anon').catch(() => undefined);
      await admin.query(`revoke "${role}" from anon`).catch(() => undefined);
      await admin.query('revoke service_role from authenticator').catch(() => undefined);
      if (!authenticatorExisted) {
        await admin.query('drop role if exists authenticator').catch(() => undefined);
      }
      await poolA.query(
        `revoke all on table public.origin_owner_revoked_sessions, public.origin_owner_login_attempts from "${role}"`,
      ).catch(() => undefined);
      await admin.query(`drop role if exists "${role}"`).catch(() => undefined);
      await admin.query(`drop role if exists "${extra}"`).catch(() => undefined);
    }
    assert.equal(await storeA.verifySchema(), true);
  });


  it('real-DB precheck SQL fails closed on abnormal inputs', async () => {
    // 事前確認SQL自体の異常系固定。未適用の使い捨てDBで実行し、
    // 最終判定1行だけを読む。実DBには一切触れない。
    const precheckDb = `origin_owner_auth_precheck_${randomBytes(8).toString('hex')}`;
    const role = `owner_auth_precheck_${randomBytes(6).toString('hex')}`;
    const extra = `owner_auth_precheck_extra_${randomBytes(6).toString('hex')}`;
    const executor = `owner_auth_precheck_exec_${randomBytes(6).toString('hex')}`;
    await admin.query(`create database "${precheckDb}"`);
    await admin.query(`create role "${role}" login nosuperuser nocreatedb nocreaterole bypassrls`);
    await admin.query(`create role "${extra}" nologin`);
    await admin.query(`create role "${executor}" nologin nosuperuser nocreatedb nocreaterole nobypassrls`);
    // 指紋（pg_control_system）読取に必要な pg_monitor を付け、
    // P16/P17 が履歴権限だけを切り分けて固定できるようにする
    await admin.query(`grant pg_monitor to "${executor}"`);
    const url = new URL(testUrl.toString());
    url.pathname = `/${precheckDb}`;
    const pool = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 10000 });
    const template = await readFile(
      new URL('../docs/OWNER_AUTH_REAL_DB_PRECHECK_2026-12-28.sql', import.meta.url),
      'utf8',
    );
    // プロジェクト指紋（M-01）: 正常系は実測指紋を期待値に渡す。
    // 指紋はクラスタ単位のため、使い捨てDBでも実測値をそのまま使う。
    const fingerprint = (await pool.query(
      `select current_database() as db,
              (select system_identifier::text from pg_control_system()) as sid`,
    )).rows[0] as { db: string; sid: string };
    const runPrecheck = async (
      appUser: string,
      asRole?: string,
      project: { db?: string; sid?: string } = {},
    ) => {
      const sql = template
        .replace("set_config('origin_auth.app_user', 'REPLACE_ME'", `set_config('origin_auth.app_user', '${appUser}'`)
        .replace("'REPLACE_ME_DB'", `'${project.db ?? fingerprint.db}'`)
        .replace("'REPLACE_ME_SYSTEM_ID'", `'${project.sid ?? fingerprint.sid}'`);
      const extract = (results: unknown) => {
        const rows = (Array.isArray(results) ? results : [results])
          .flatMap((r) => (r as { rows: Record<string, unknown>[] }).rows)
          .filter((r) => 'overall_ready_for_apply_decision' in r);
        assert.equal(rows.length, 1);
        return rows[0];
      };
      if (!asRole) return extract(await pool.query(sql));
      // 実行ロール自体の権限不足を固定するため、専用ロールへ
      // SET ROLE してから事前確認SQL全文を実行する。
      const client = await pool.connect();
      try {
        await client.query(`set role "${asRole}"`);
        return extract(await client.query(sql));
      } catch (error) {
        // 例外停止（P21等）ではトランザクションが中断状態で残る。
        // プールへ戻す前に閉じ、次回実行へ持ち越さない。
        await client.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        await client.query('reset role').catch(() => undefined);
        client.release();
      }
    };
    try {
      // 履歴確認は必須のため、正常系には履歴テーブル（記録なし）が要る
      await pool.query('create schema supabase_migrations');
      await pool.query(
        'create table supabase_migrations.schema_migrations (version text primary key, name text)',
      );
      // P1: 置換忘れは false
      assert.equal((await runPrecheck('REPLACE_ME')).overall_ready_for_apply_decision, false);
      // P2: 正常な最小構成（未適用・所属なし・BYPASSRLS）は true
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P3/P4: 予約ロール名の指定は自明に通さない
      assert.equal((await runPrecheck('service_role')).overall_ready_for_apply_decision, false);
      assert.equal((await runPrecheck('anon')).overall_ready_for_apply_decision, false);
      // P5: 同名ビューも名前衝突として false
      await pool.query('create view public.origin_owner_revoked_sessions as select 1 as sid_hash');
      const viewRow = await runPrecheck(role);
      assert.equal(viewRow.tables_absent, false);
      assert.equal(viewRow.overall_ready_for_apply_decision, false);
      await pool.query('drop view public.origin_owner_revoked_sessions');
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P6: 既定ACLで他ロールへ自動付与される構成は false
      const me = (await pool.query('select current_user as me')).rows[0].me as string;
      await pool.query(
        `alter default privileges for role "${me}" in schema public grant select on tables to "${extra}"`,
      );
      const aclRow = await runPrecheck(role);
      assert.equal(aclRow.default_acl_safe, false);
      assert.equal(aclRow.overall_ready_for_apply_decision, false);
      await pool.query(
        `alter default privileges for role "${me}" in schema public revoke select on tables from "${extra}"`,
      );
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P7: ログイン不可へ変えた接続ユーザーは false
      await admin.query(`alter role "${role}" nologin`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, false);
      await admin.query(`alter role "${role}" login`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P8: 履歴に 20261225200000 の記録があれば適用済みとして false
      await pool.query(
        "insert into supabase_migrations.schema_migrations (version, name) values ('20261225200000', 'origin_owner_session_store')",
      );
      const histRow = await runPrecheck(role);
      assert.equal(histRow.migration_history_record_absent, false);
      assert.equal(histRow.overall_ready_for_apply_decision, false);
      await pool.query(
        "delete from supabase_migrations.schema_migrations where version = '20261225200000'",
      );
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P9: 履歴テーブル自体が無い（履歴未確認）も false（任意確認にしない）
      await pool.query('drop table supabase_migrations.schema_migrations');
      const noHistRow = await runPrecheck(role);
      assert.equal(noHistRow.migration_history_table_exists, false);
      assert.equal(noHistRow.overall_ready_for_apply_decision, false);
      await pool.query(
        'create table supabase_migrations.schema_migrations (version text primary key, name text)',
      );
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P10: 存在しない接続ユーザー・空文字は false
      assert.equal((await runPrecheck('owner_auth_no_such_role')).overall_ready_for_apply_decision, false);
      assert.equal((await runPrecheck('')).overall_ready_for_apply_decision, false);
      // P11: BYPASSRLS を失った接続ユーザーは false
      await admin.query(`alter role "${role}" nobypassrls`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, false);
      await admin.query(`alter role "${role}" bypassrls`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P12: 接続ユーザーの想定外ロールへの所属は false
      await admin.query(`grant "${extra}" to "${role}"`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, false);
      await admin.query(`revoke "${extra}" from "${role}"`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P13: 想定外ロールが接続ユーザーへ所属する逆方向経路は false
      // （共有ロール anon/service_role への付与は並行する他テストと
      //   競合するため、専用ロール同士で固定する）
      await admin.query(`grant "${role}" to "${extra}"`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, false);
      await admin.query(`revoke "${role}" from "${extra}"`);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P14: public スキーマへの PUBLIC CREATE は false
      await pool.query('grant create on schema public to public');
      const schemaRow = await runPrecheck(role);
      assert.equal(schemaRow.public_schema_create_safe, false);
      assert.equal(schemaRow.overall_ready_for_apply_decision, false);
      await pool.query('revoke create on schema public from public');
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P15: 対象テーブルが実在すれば適用済み／衝突として false
      await pool.query('create table public.origin_owner_login_attempts (key_hash text)');
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, false);
      await pool.query('drop table public.origin_owner_login_attempts');
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P16: 履歴テーブルは存在するが実行ロールに SELECT 権限が無い
      // 場合は、履歴確認不能（unknown）として false（M-02）。
      // スキーマ USAGE だけ与え、テーブル SELECT は与えない。
      await pool.query(`grant usage on schema supabase_migrations to "${executor}"`);
      await pool.query(
        `revoke all on table supabase_migrations.schema_migrations from "${executor}"`,
      );
      const noSelectRow = await runPrecheck(role, executor);
      assert.equal(noSelectRow.migration_history_table_exists, true);
      assert.equal(noSelectRow.migration_history_record_absent, false);
      assert.equal(noSelectRow.overall_ready_for_apply_decision, false);
      // SELECT を与えれば同じ実行ロールで true に戻る
      // （権限不足だけが false の原因であることの固定）。
      await pool.query(
        `grant select on table supabase_migrations.schema_migrations to "${executor}"`,
      );
      assert.equal((await runPrecheck(role, executor)).overall_ready_for_apply_decision, true);
      // P17: スキーマ USAGE 自体が無い場合も履歴確認不能として false。
      await pool.query(`revoke usage on schema supabase_migrations from "${executor}"`);
      const noUsageRow = await runPrecheck(role, executor);
      assert.equal(noUsageRow.migration_history_record_absent, false);
      assert.equal(noUsageRow.overall_ready_for_apply_decision, false);
      await pool.query(`grant usage on schema supabase_migrations to "${executor}"`);
      assert.equal((await runPrecheck(role, executor)).overall_ready_for_apply_decision, true);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P18: プロジェクト指紋の system_identifier が違えば、DB名が
      // 一致していても project_identified=false で overall=false
      // （DB名が同じ別プロジェクトへの誤適用防止、M-01）
      const wrongSidRow = await runPrecheck(role, undefined, { sid: '0' });
      assert.equal(wrongSidRow.project_identified, false);
      assert.equal(wrongSidRow.overall_ready_for_apply_decision, false);
      // P19: 指紋未置換（第1段階の記録回）は overall=false だが、
      // 実測指紋が出力され記録できること
      const firstPassRow = await runPrecheck(role, undefined, {
        db: 'REPLACE_ME_DB', sid: 'REPLACE_ME_SYSTEM_ID',
      });
      assert.equal(firstPassRow.project_identified, false);
      assert.equal(firstPassRow.overall_ready_for_apply_decision, false);
      assert.equal(firstPassRow.actual_database_name, fingerprint.db);
      assert.equal(firstPassRow.actual_system_identifier, fingerprint.sid);
      // P20: DB名だけが違う場合も project_identified=false
      const wrongDbRow = await runPrecheck(role, undefined, { db: 'some_other_database' });
      assert.equal(wrongDbRow.project_identified, false);
      assert.equal(wrongDbRow.overall_ready_for_apply_decision, false);
      assert.equal((await runPrecheck(role)).overall_ready_for_apply_decision, true);
      // P21: 指紋が読めない実行ロールでは、unknown のまま判定へ
      // 進まず例外で停止する（M-05）。第1段階の記録回（指紋
      // 未置換）でも同じく停止する。素のPostgresでは
      // pg_control_system() は PUBLIC EXECUTE（proacl null）で
      // pg_monitor 剥奪だけでは読めてしまうため、使い捨てDB内
      // だけで PUBLIC EXECUTE を剥奪し、制限された実行環境
      // （Supabase等）を再現する。実DBでは行わない。
      await admin.query(`revoke pg_monitor from "${executor}"`);
      await pool.query('revoke execute on function pg_control_system() from public');
      await pool.query(
        `revoke execute on function pg_control_system() from "${executor}"`,
      ).catch(() => undefined);
      // 剥奪が実際に効いたことを先に固定する（効いていない環境では
      // 後段の例外停止assertが理由不明の失敗になるため、ここで切り分ける）。
      const canExecute = (await pool.query(
        `select has_function_privilege($1, 'pg_control_system()', 'execute')
           as allowed`,
        [executor],
      )).rows[0] as { allowed: boolean };
      assert.equal(canExecute.allowed, false);
      await assert.rejects(
        runPrecheck(role, executor),
        /precheck project fingerprint unreadable; stopping/,
      );
      await assert.rejects(
        runPrecheck(role, executor, {
          db: 'REPLACE_ME_DB', sid: 'REPLACE_ME_SYSTEM_ID',
        }),
        /precheck project fingerprint unreadable; stopping/,
      );
      // 権限を戻せば通常どおり判定まで到達する（停止が権限不足に
      // よるもので、SQL自体の破損でないことの確認）
      await pool.query('grant execute on function pg_control_system() to public');
      await admin.query(`grant pg_monitor to "${executor}"`);
      assert.equal((await runPrecheck(role, executor)).overall_ready_for_apply_decision, true);
    } finally {
      await pool.end();
      await admin.query(
        'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [precheckDb],
      ).catch(() => undefined);
      await admin.query(`drop database if exists "${precheckDb}"`).catch(() => undefined);
      await admin.query(`drop role if exists "${role}"`).catch(() => undefined);
      await admin.query(`drop role if exists "${extra}"`).catch(() => undefined);
      await admin.query(`drop role if exists "${executor}"`).catch(() => undefined);
    }
  });

  it('rollback SQL guards prevent misoperation and reapply restores schema', async () => {
    // ロールバックSQLの誤操作防止固定（2026-12-30、外部9.28据え置き
    // 運用指摘対応）。使い捨てDBのみ。実DBには一切触れない。
    const rollbackDb = `origin_owner_auth_rollback_${randomBytes(8).toString('hex')}`;
    await admin.query(`create database "${rollbackDb}"`);
    const url = new URL(testUrl.toString());
    url.pathname = `/${rollbackDb}`;
    const pool = new Pool({ connectionString: url.toString(), max: 1, connectionTimeoutMillis: 10000 });
    const template = await readFile(
      new URL('../docs/OWNER_AUTH_ROLLBACK_2026-12-29.sql', import.meta.url),
      'utf8',
    );
    const migration = await readFile(
      new URL('../supabase/migrations/20261225200000_origin_owner_session_store.sql', import.meta.url),
      'utf8',
    );
    const tableCount = async () => Number((await pool.query(
      `select count(*)::int as n from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relname in ('origin_owner_revoked_sessions',
                           'origin_owner_login_attempts')`,
    )).rows[0].n);
    const rollbackFingerprint = (await pool.query(
      `select (select system_identifier::text from pg_control_system()) as sid`,
    )).rows[0] as { sid: string };
    const runRollback = async (opts: {
      confirm?: string; db?: string; systemId?: string;
      mode?: string; commit?: boolean; asRole?: string;
    } = {}) => {
      let sql = template;
      if (opts.confirm) sql = sql.replace("'REPLACE_ME_CONFIRM'", `'${opts.confirm}'`);
      if (opts.db) sql = sql.replace("'REPLACE_ME_DB'", `'${opts.db}'`);
      if (opts.systemId) sql = sql.replace("'REPLACE_ME_SYSTEM_ID'", `'${opts.systemId}'`);
      if (opts.mode) {
        sql = sql.replace(
          "set_config('origin_auth.rollback_mode', 'dry-run'",
          `set_config('origin_auth.rollback_mode', '${opts.mode}'`,
        );
      }
      if (opts.commit) {
        assert.equal(sql.split('\nrollback; --').length, 2);
        sql = sql.replace('\nrollback; --', '\ncommit; --');
      }
      const client = await pool.connect();
      try {
        if (opts.asRole) await client.query(`set role "${opts.asRole}"`);
        await client.query(sql);
      } finally {
        // 例外時は中断トランザクションが残るため必ず戻す
        await client.query('rollback').catch(() => undefined);
        if (opts.asRole) await client.query('reset role').catch(() => undefined);
        client.release();
      }
    };
    const dry = {
      confirm: 'DRYRUN_ROLLBACK_OWNER_AUTH_20261225200000',
      db: rollbackDb,
      systemId: rollbackFingerprint.sid,
    };
    try {
      await pool.query(migration);
      await pool.query('create schema supabase_migrations');
      await pool.query(
        'create table supabase_migrations.schema_migrations (version text primary key, name text)',
      );
      await pool.query(
        "insert into supabase_migrations.schema_migrations (version, name) values ('20261225200000', 'origin_owner_session_store')",
      );
      await pool.query(
        `insert into public.origin_owner_revoked_sessions (sid_hash, expires_at)
         values ('${'a'.repeat(64)}', now() + interval '1 day')`,
      );
      assert.equal(await tableCount(), 2);

      // R1: 置換忘れ（既定プレースホルダ）は止まり、テーブルは残る
      await assert.rejects(runRollback(), /rollback confirmation mismatch/);
      assert.equal(await tableCount(), 2);
      // R2: 対象DBの取り違えは指紋不一致で止まる
      await assert.rejects(
        runRollback({ ...dry, db: 'some_other_database' }),
        /rollback project fingerprint mismatch/,
      );
      assert.equal(await tableCount(), 2);
      // R3: 末尾だけ COMMIT に変えても、ドライラン末尾の意図的中断で
      // 確定しない（中断トランザクションの COMMIT はロールバック）
      await assert.rejects(
        runRollback({ ...dry, commit: true }),
        /dry-run complete: intentional abort/,
      );
      assert.equal(await tableCount(), 2);
      // R4: commit モードにドライラン用トークンを組み合わせても止まる
      await assert.rejects(
        runRollback({ ...dry, mode: 'commit', commit: true }),
        /rollback confirmation mismatch \(commit\)/,
      );
      assert.equal(await tableCount(), 2);
      // R5: 予約ロール（service_role）では実行できない
      await assert.rejects(
        runRollback({ ...dry, asRole: 'service_role' }),
        /rollback executor role is not allowed/,
      );
      assert.equal(await tableCount(), 2);
      // R6: 正しいドライランは意図的中断で終わり、テーブル・行が残る
      await assert.rejects(runRollback(dry), /dry-run complete: intentional abort/);
      assert.equal(await tableCount(), 2);
      assert.equal(Number((await pool.query(
        'select count(*)::int as n from public.origin_owner_revoked_sessions',
      )).rows[0].n), 1);
      // R7: 部分状態（片方だけ存在）では消さずに止まる
      await pool.query('drop table public.origin_owner_login_attempts');
      await assert.rejects(runRollback(dry), /partial state/);
      assert.equal(await tableCount(), 1);
      await pool.query(migration);
      assert.equal(await tableCount(), 2);
      // R8: 形状改変（CHECK制約欠落）では同名の別物として止まる
      await pool.query(
        'alter table public.origin_owner_login_attempts drop constraint origin_owner_login_attempts_count_positive',
      );
      await assert.rejects(runRollback(dry), /shape mismatch \(constraints exact\)/);
      assert.equal(await tableCount(), 2);
      await pool.query(
        `alter table public.origin_owner_login_attempts
         add constraint origin_owner_login_attempts_count_positive check (attempt_count >= 1)`,
      );
      // R9: 履歴レコードが無い不整合では止まる
      await pool.query(
        "delete from supabase_migrations.schema_migrations where version = '20261225200000'",
      );
      await assert.rejects(runRollback(dry), /migration history record absent/);
      assert.equal(await tableCount(), 2);
      await pool.query(
        "insert into supabase_migrations.schema_migrations (version, name) values ('20261225200000', 'origin_owner_session_store')",
      );
      // R10: DB名が一致しても system_identifier が違えば指紋不一致で
      // 止まる（DB名が同じ別プロジェクトでの誤実行防止、M-01）
      await assert.rejects(
        runRollback({ ...dry, systemId: '0' }),
        /rollback project fingerprint mismatch/,
      );
      assert.equal(await tableCount(), 2);
      // R11: 形状完全一致（M-02）: カラム改名（件数は同じ6件）でも止まる
      await pool.query(
        'alter table public.origin_owner_revoked_sessions rename column created_at to created_at_x',
      );
      await assert.rejects(runRollback(dry), /shape mismatch \(columns exact\)/);
      assert.equal(await tableCount(), 2);
      await pool.query(
        'alter table public.origin_owner_revoked_sessions rename column created_at_x to created_at',
      );
      // R12: 同名CHECKの弱体化（定義だけ変更）でも止まる
      await pool.query(
        'alter table public.origin_owner_login_attempts drop constraint origin_owner_login_attempts_count_positive',
      );
      await pool.query(
        `alter table public.origin_owner_login_attempts
         add constraint origin_owner_login_attempts_count_positive check (attempt_count >= 0)`,
      );
      await assert.rejects(runRollback(dry), /shape mismatch \(constraints exact\)/);
      assert.equal(await tableCount(), 2);
      await pool.query(
        'alter table public.origin_owner_login_attempts drop constraint origin_owner_login_attempts_count_positive',
      );
      await pool.query(
        `alter table public.origin_owner_login_attempts
         add constraint origin_owner_login_attempts_count_positive check (attempt_count >= 1)`,
      );
      // R13: デフォルト改変・ポリシー追加・anonへの付与でも止まる
      await pool.query(
        'alter table public.origin_owner_login_attempts alter column attempt_count set default 10',
      );
      await assert.rejects(runRollback(dry), /shape mismatch \(columns exact\)/);
      await pool.query(
        'alter table public.origin_owner_login_attempts alter column attempt_count set default 1',
      );
      await pool.query(
        'create policy owner_auth_tamper on public.origin_owner_revoked_sessions for select using (true)',
      );
      await assert.rejects(runRollback(dry), /shape mismatch \(policies\/triggers\/rules\)/);
      await pool.query(
        'drop policy owner_auth_tamper on public.origin_owner_revoked_sessions',
      );
      await pool.query('grant select on public.origin_owner_revoked_sessions to anon');
      await assert.rejects(runRollback(dry), /shape mismatch \(acl exact\)/);
      assert.equal(await tableCount(), 2);
      await pool.query('revoke select on public.origin_owner_revoked_sessions from anon');
      // R14: 復旧後は正しいドライランが再び意図的中断まで通る
      // （改変ケースの復旧漏れで後段が落ちていないことの固定）
      await assert.rejects(runRollback(dry), /dry-run complete: intentional abort/);
      assert.equal(await tableCount(), 2);
      // R15: 正しい commit 手順でのみ消え、履歴レコードは残る
      await runRollback({
        confirm: 'COMMIT_ROLLBACK_OWNER_AUTH_20261225200000',
        db: rollbackDb, systemId: rollbackFingerprint.sid,
        mode: 'commit', commit: true,
      });
      assert.equal(await tableCount(), 0);
      assert.equal(Number((await pool.query(
        "select count(*)::int as n from supabase_migrations.schema_migrations where version = '20261225200000'",
      )).rows[0].n), 1);
      // R16: 再適用（使い捨てDBでのDDL再実行）でスキーマが復旧し
      // verifySchema が通る。実DBの再適用は新バージョンの
      // マイグレーションとして別途承認する（手順書の再適用節）。
      await pool.query(migration);
      assert.equal(await tableCount(), 2);
      const store = new PostgresOwnerSessionStore(pool);
      assert.equal(await store.verifySchema(), true);
    } finally {
      await pool.end();
      await admin.query(
        'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1', [rollbackDb],
      ).catch(() => undefined);
      await admin.query(`drop database if exists "${rollbackDb}"`).catch(() => undefined);
    }
  });

  it('unreachable database fails closed', async () => {
    const dead = new Pool({
      host: '127.0.0.1', port: 1, database: databaseName,
      user: 'postgres', max: 1, connectionTimeoutMillis: 1000,
    });
    const store = new PostgresOwnerSessionStore(dead);
    assert.equal(await store.verifySchema(), false);
    await assert.rejects(store.isRevoked(SID, Date.now()), /OWNER_STORE_UNAVAILABLE/);
    await dead.end();
  });
});

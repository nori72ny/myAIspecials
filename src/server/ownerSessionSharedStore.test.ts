import { describe, expect, it } from "vitest";
import {
  InMemoryOwnerSessionStore,
  PostgresOwnerSessionStore,
  createOwnerSessionStoreFromEnv,
  ownerSharedStoreRequired,
  type OwnerSqlExecutor,
} from "./ownerSessionSharedStore.js";

const HASH = "a".repeat(64);

describe("owner session shared store", () => {
  it("memory store: revoke persists until expiry and attempts count atomically", async () => {
    const store = new InMemoryOwnerSessionStore();
    await store.revoke(HASH, 10_000);
    expect(await store.isRevoked(HASH, 9_999)).toBe(true);
    expect(await store.isRevoked(HASH, 10_000)).toBe(false);
    for (let i = 0; i < 10; i++) expect(await store.hitLoginAttempt(HASH, 10, 60_000, 1_000)).toBe(true);
    expect(await store.hitLoginAttempt(HASH, 10, 60_000, 1_000)).toBe(false);
    expect(await store.hitLoginAttempt(HASH, 10, 60_000, 61_000)).toBe(true);
  });

  it("postgres store: revoke never deletes unexpired rows; errors fail closed", async () => {
    const calls: string[] = [];
    const ok: OwnerSqlExecutor = {
      async query(text) {
        calls.push(text);
        return { rows: [{ sid_hash: HASH, attempt_count: 11 }] as never[], rowCount: 1 };
      },
    };
    const store = new PostgresOwnerSessionStore(ok);
    await store.revoke(HASH, Date.now() + 60_000);
    expect(calls[0]).toContain("expires_at <= now()");
    expect(calls[1]).toContain("on conflict (sid_hash)");
    expect(await store.isRevoked(HASH, Date.now())).toBe(true);
    expect(await store.hitLoginAttempt(HASH, 10, 60_000, Date.now())).toBe(false);
    // 蓄積対策: 期限切れ試行行の上限付き掃除が先に走る
    expect(calls.some((c) => c.includes("delete from public.origin_owner_login_attempts") && c.includes("limit 500"))).toBe(true);
    const broken: OwnerSqlExecutor = { async query() { throw new Error("down"); } };
    const failing = new PostgresOwnerSessionStore(broken);
    await expect(failing.isRevoked(HASH, Date.now())).rejects.toThrow("OWNER_STORE_UNAVAILABLE");
    await expect(failing.revoke(HASH, Date.now())).rejects.toThrow("OWNER_STORE_UNAVAILABLE");
    await expect(failing.hitLoginAttempt(HASH, 10, 60_000, Date.now())).rejects.toThrow("OWNER_STORE_UNAVAILABLE");
    expect(await failing.isRevoked("not-a-hash", Date.now())).toBe(true);
  });

  it("env: no database URL means no shared store; require switch is exact 'true'", () => {
    expect(createOwnerSessionStoreFromEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(createOwnerSessionStoreFromEnv({ POSTGRES_URL: "https://example.com" } as NodeJS.ProcessEnv)).toBeUndefined();
    expect(ownerSharedStoreRequired({ ORIGIN_OWNER_AUTH_REQUIRE_SHARED_STORE: "true" } as NodeJS.ProcessEnv)).toBe(true);
    expect(ownerSharedStoreRequired({ ORIGIN_OWNER_AUTH_REQUIRE_SHARED_STORE: "TRUE" } as NodeJS.ProcessEnv)).toBe(false);
  });

  it("verifySchema: tables, columns, constraints, index and privileges; no success cache", async () => {
    const mk = (ready: boolean): OwnerSqlExecutor => ({
      async query(text) {
        expect(text).toContain("relrowsecurity");
        expect(text).toContain("information_schema.columns");
        expect(text).toContain("origin_owner_revoked_expires_idx");
        expect(text).toContain("has_table_privilege('service_role'");
        expect(text).toContain("has_table_privilege(current_user");
        // 実定義検証: 同名の不正定義を通さない
        expect(text).toContain("pg_get_constraintdef");
        expect(text).toContain("pg_get_indexdef");
        expect(text).toContain("is_nullable = 'NO'");
        expect(text).toContain("pg_policies");
        expect(text).toContain("aclexplode");
        return { rows: [{ ready }] as never[], rowCount: 1 };
      },
    });
    expect(await new PostgresOwnerSessionStore(mk(true)).verifySchema()).toBe(true);
    expect(await new PostgresOwnerSessionStore(mk(false)).verifySchema()).toBe(false);
    // 成功をキャッシュしない: RLS無効化後は次の確認で即 false。
    let ready = true;
    const flipping: OwnerSqlExecutor = {
      async query() { return { rows: [{ ready }] as never[], rowCount: 1 }; },
    };
    const store = new PostgresOwnerSessionStore(flipping);
    expect(await store.verifySchema()).toBe(true);
    ready = false;
    expect(await store.verifySchema()).toBe(false);
    const broken: OwnerSqlExecutor = { async query() { throw new Error("down"); } };
    expect(await new PostgresOwnerSessionStore(broken).verifySchema()).toBe(false);
    expect(await new InMemoryOwnerSessionStore().verifySchema()).toBe(false);
  });
});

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
});

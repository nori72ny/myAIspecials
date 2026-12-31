import { createHash } from "node:crypto";
import { hashOwnerPassphrase, ownerLoginAttemptKey, readOwnerAuthConfig } from "./ownerSessionAuth.js";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createOriginApp } from "./createOriginApp.js";
import { InMemoryOwnerSessionStore, type OwnerSessionSharedStore } from "./ownerSessionSharedStore.js";

const PASSPHRASE = "test-only-generated-passphrase-0123456789";
const STORED_HASH = hashOwnerPassphrase(PASSPHRASE, Buffer.alloc(16, 7));
function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    ORIGIN_OWNER_AUTH_ENABLED: "true", APP_URL: "http://127.0.0.1",
    ORIGIN_OWNER_SESSION_SECRET: "test-only-signing-secret-0123456789abcdef",
    ORIGIN_OWNER_PASSPHRASE_SCRYPT: STORED_HASH,
    ...overrides,
  } as NodeJS.ProcessEnv;
}
const ORIGIN = "http://127.0.0.1";

/** 実DBの代わりにkindだけpostgresを名乗る共有ストア（認証ONはPostgres必須のため）。 */
function fakePostgresStore(inner = new InMemoryOwnerSessionStore()): OwnerSessionSharedStore {
  return {
    kind: "postgres",
    revoke: (sidHash, expiresAtMs) => inner.revoke(sidHash, expiresAtMs),
    isRevoked: (sidHash, nowMs) => inner.isRevoked(sidHash, nowMs),
    hitLoginAttempt: (keyHash, limit, windowMs, nowMs) => inner.hitLoginAttempt(keyHash, limit, windowMs, nowMs),
    verifySchema: async () => true,
  };
}
function appWithStore(overrides: Record<string, string | undefined> = {}) {
  return createOriginApp(env(overrides), { ownerSessionStore: fakePostgresStore() });
}

/**
 * レート制限は60秒固定窓（分境界でリセット）のため、実時刻のまま
 * 試行すると境界跨ぎでカウンタが戻り、429期待が401になる（フレーク）。
 * Date.now を窓中央の定数へ完全固定し、実行時間（CI負荷でのscrypt遅延
 * 含む）によらず境界跨ぎを決定的に排除する。タイマー自体は実時間の
 * ままなので、supertest等の待機には影響しない。
 * 戻り値の関数で必ず復元すること。
 */
function pinClockToWindowMiddle(): () => void {
  const pinned = Math.floor(Date.now() / 60_000) * 60_000 + 30_000;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => pinned);
  return () => spy.mockRestore();
}

describe("owner session router (shadow, default OFF)", () => {
  it("disabled by default: login/status fail closed with 503", async () => {
    const app = createOriginApp({} as NodeJS.ProcessEnv);
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_DISABLED");
    const status = await request(app).get("/api/owner/session/status");
    expect(status.status).toBe(503);
    expect(status.body.authenticated).toBe(false);
  });
  it("enabled but unconfigured: 503 OWNER_AUTH_NOT_CONFIGURED", async () => {
    const app = createOriginApp({ ORIGIN_OWNER_AUTH_ENABLED: "true" } as NodeJS.ProcessEnv);
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_NOT_CONFIGURED");
  });
  it("cross-origin login is blocked; wrong passphrase is a single 401 code", { timeout: 60_000 }, async () => {
    const app = appWithStore();
    const cross = await request(app).post("/api/owner/session/login").set("Origin", "https://evil.example").send({ passphrase: PASSPHRASE });
    expect(cross.status).toBe(403);
    const wrong = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: "wrong" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe("OWNER_AUTH_FAILED");
  });
  it("login issues __Host- cookie; status reflects it; logout expires it", { timeout: 60_000 }, async () => {
    const app = appWithStore();
    const before = await request(app).get("/api/owner/session/status");
    expect(before.body.authenticated).toBe(false);
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(200);
    expect(login.body.authenticated).toBe(true);
    expect(typeof login.body.csrfToken).toBe("string");
    const setCookie = String(login.headers["set-cookie"]);
    expect(setCookie).toContain("__Host-origin-owner=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookie = setCookie.split(";")[0];
    const status = await request(app).get("/api/owner/session/status").set("Cookie", cookie);
    expect(status.body.authenticated).toBe(true);
    expect(status.body.freshAuth).toBe(true);
    const logout = await request(app).post("/api/owner/session/logout").set("Origin", ORIGIN).set("Cookie", cookie)
      .set("x-origin-csrf", login.body.csrfToken).send({});
    expect(logout.status).toBe(200);
    expect(String(logout.headers["set-cookie"])).toContain("Max-Age=0");
    // リプレイ: ログアウト済みCookieの再送は未認証
    const replay = await request(app).get("/api/owner/session/status").set("Cookie", cookie);
    expect(replay.body.authenticated).toBe(false);
  });
  it("disabled: logout also fails closed and existing routes are unchanged", async () => {
    const app = createOriginApp({} as NodeJS.ProcessEnv);
    const logout = await request(app).post("/api/owner/session/logout").set("Origin", ORIGIN).send({});
    expect(logout.status).toBe(503);
    expect(logout.body.code).toBe("OWNER_AUTH_DISABLED");
    const health = await request(app).get("/health");
    expect(health.status).toBe(200);
  });
  it("enabled but unconfigured: status is 503, never authenticated", async () => {
    const app = createOriginApp({ ORIGIN_OWNER_AUTH_ENABLED: "true" } as NodeJS.ProcessEnv);
    const status = await request(app).get("/api/owner/session/status");
    expect(status.status).toBe(503);
    expect(status.body.authenticated).toBe(false);
  });
  it("missing or non-string passphrase is the same single 401 code", { timeout: 60_000 }, async () => {
    const app = appWithStore();
    for (const body of [{}, { passphrase: 123 }, { passphrase: "" }]) {
      const res = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send(body);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("OWNER_AUTH_FAILED");
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
  });
  it("cross-origin logout is blocked; duplicate cookie is unauthenticated", async () => {
    const app = appWithStore();
    const cross = await request(app).post("/api/owner/session/logout").set("Origin", "https://evil.example").send({});
    expect(cross.status).toBe(403);
    const dup = await request(app).get("/api/owner/session/status")
      .set("Cookie", "__Host-origin-owner=a.b; __Host-origin-owner=c.d");
    expect(dup.body.authenticated).toBe(false);
  });
  it("login is rate limited after repeated attempts", { timeout: 60_000 }, async () => {
    const restore = pinClockToWindowMiddle();
    try {
      const app = appWithStore();
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const res = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: "wrong" });
        statuses.push(res.status);
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    } finally {
      restore();
    }
  });
  it("logout without CSRF token is 403 and session stays valid", { timeout: 60_000 }, async () => {
    const app = appWithStore();
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const noCsrf = await request(app).post("/api/owner/session/logout").set("Origin", ORIGIN).set("Cookie", cookie).send({});
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe("OWNER_AUTH_CSRF_REQUIRED");
    const wrongCsrf = await request(app).post("/api/owner/session/logout").set("Origin", ORIGIN).set("Cookie", cookie)
      .set("x-origin-csrf", "wrong-token").send({});
    expect(wrongCsrf.status).toBe(403);
    const status = await request(app).get("/api/owner/session/status").set("Cookie", cookie);
    expect(status.body.authenticated).toBe(true);
  });
  it("tampered cookie is unauthenticated", async () => {
    const app = appWithStore();
    const status = await request(app).get("/api/owner/session/status").set("Cookie", "__Host-origin-owner=abc.def");
    expect(status.body.authenticated).toBe(false);
  });
  it("shared store: logout on one instance revokes replay on another", { timeout: 60_000 }, async () => {
    const store = new InMemoryOwnerSessionStore();
    const appA = createOriginApp(env(), { ownerSessionStore: fakePostgresStore(store) });
    const appB = createOriginApp(env(), { ownerSessionStore: fakePostgresStore(store) });
    const login = await request(appA).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const logout = await request(appA).post("/api/owner/session/logout").set("Origin", ORIGIN).set("Cookie", cookie)
      .set("x-origin-csrf", login.body.csrfToken).send({});
    expect(logout.status).toBe(200);
    const replay = await request(appB).get("/api/owner/session/status").set("Cookie", cookie);
    expect(replay.body.authenticated).toBe(false);
  });
  it("shared store: global login limit counts across instances (11th is 429)", { timeout: 60_000 }, async () => {
    const restore = pinClockToWindowMiddle();
    try {
      const store = new InMemoryOwnerSessionStore();
      const globalKey = ownerLoginAttemptKey(readOwnerAuthConfig(env())!, "global", "owner-login");
      const now = Date.now();
      for (let i = 0; i < 10; i += 1) await store.hitLoginAttempt(globalKey, 10, 60_000, now);
      const appB = createOriginApp(env(), { ownerSessionStore: fakePostgresStore(store) });
      const res = await request(appB).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: "wrong" });
      expect(res.status).toBe(429);
    } finally {
      restore();
    }
  });
  it("attempt keys handed to the store are HMACs, never plain IP hashes (M-04)", { timeout: 60_000 }, async () => {
    const inner = new InMemoryOwnerSessionStore();
    const seen: string[] = [];
    const capturing: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, e) => inner.revoke(h, e),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => { seen.push(h); return inner.hitLoginAttempt(h, l, w, n); },
      verifySchema: async () => true,
    };
    const app = createOriginApp(env(), { ownerSessionStore: capturing });
    const res = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: "wrong" });
    expect(res.status).toBe(401);
    // IP別＋全体の2キーが渡り、どちらもhex64
    expect(seen).toHaveLength(2);
    for (const key of seen) expect(key).toMatch(/^[0-9a-f]{64}$/);
    // 全体キーは署名鍵HMACと一致する
    expect(seen[1]).toBe(ownerLoginAttemptKey(readOwnerAuthConfig(env())!, "global", "owner-login"));
    // IPキーは候補IPの素ハッシュ（旧v1・プレフィックスなし）と一致しない
    for (const candidate of ["127.0.0.1", "::ffff:127.0.0.1", "::1", "unknown"]) {
      expect(seen[0]).not.toBe(createHash("sha256").update(`origin.owner.attempt.v1:ip:${candidate}`).digest("hex"));
      expect(seen[0]).not.toBe(createHash("sha256").update(candidate).digest("hex"));
    }
  });
  it("store failure and missing required shared store fail closed with 503", { timeout: 60_000 }, async () => {
    const broken: OwnerSessionSharedStore = {
      kind: "postgres",
      async revoke() { throw new Error("down"); },
      async isRevoked() { throw new Error("down"); },
      async hitLoginAttempt() { throw new Error("down"); },
      async verifySchema() { return true; },
    };
    const app = createOriginApp(env(), { ownerSessionStore: broken });
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_STORE_UNAVAILABLE");
    // DB未構成（スイッチなしでも）認証ONは503: メモリストアで本番認証しない
    const noDb = createOriginApp(env());
    const blocked = await request(noDb).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(blocked.status).toBe(503);
    expect(blocked.body.code).toBe("OWNER_AUTH_STORE_UNAVAILABLE");
    const memory = createOriginApp(env(), { ownerSessionStore: new InMemoryOwnerSessionStore() });
    const memoryBlocked = await request(memory).get("/api/owner/session/status");
    expect(memoryBlocked.status).toBe(503);
    expect(memoryBlocked.body.code).toBe("OWNER_AUTH_STORE_UNAVAILABLE");
  });

  it("schema not applied: login/status auto-blocked with 503 OWNER_AUTH_SCHEMA_NOT_APPLIED", async () => {
    const inner = new InMemoryOwnerSessionStore();
    const unapplied: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, e) => inner.revoke(h, e),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => false,
    };
    const app = createOriginApp(env(), { ownerSessionStore: unapplied });
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_SCHEMA_NOT_APPLIED");
    const status = await request(app).get("/api/owner/session/status");
    expect(status.status).toBe(503);
    expect(status.body.code).toBe("OWNER_AUTH_SCHEMA_NOT_APPLIED");
    expect(status.body.authenticated).toBe(false);
  });
  it("non-interference: auth OFF never touches the store schema check", async () => {
    const exploding: OwnerSessionSharedStore = {
      kind: "postgres",
      async revoke() { throw new Error("must not be called"); },
      async isRevoked() { throw new Error("must not be called"); },
      async hitLoginAttempt() { throw new Error("must not be called"); },
      async verifySchema() { throw new Error("must not be called"); },
    };
    const app = createOriginApp({} as NodeJS.ProcessEnv, { ownerSessionStore: exploding });
    const login = await request(app).post("/api/owner/session/login").set("Origin", ORIGIN).send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(503);
    expect(login.body.code).toBe("OWNER_AUTH_DISABLED");
  });

  it("common-guard equivalence: contradictory fetch-metadata blocks login/logout/status before store", async () => {
    let schemaChecks = 0;
    const inner = new InMemoryOwnerSessionStore();
    const counting: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, e) => inner.revoke(h, e),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => { schemaChecks++; return true; },
    };
    const app = createOriginApp(env(), { ownerSessionStore: counting });
    for (const site of ["cross-site", "same-site", "none"]) {
      const login = await request(app).post("/api/owner/session/login")
        .set("Origin", ORIGIN).set("Sec-Fetch-Site", site).send({ passphrase: PASSPHRASE });
      expect(login.status).toBe(403);
      expect(login.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
      expect(login.headers["set-cookie"]).toBeUndefined();
    }
    const navigate = await request(app).post("/api/owner/session/logout")
      .set("Origin", ORIGIN).set("Sec-Fetch-Site", "same-origin")
      .set("Sec-Fetch-Mode", "navigate").set("Sec-Fetch-Dest", "document").send({});
    expect(navigate.status).toBe(403);
    const status = await request(app).get("/api/owner/session/status")
      .set("Sec-Fetch-Site", "cross-site").set("Sec-Fetch-Mode", "no-cors").set("Sec-Fetch-Dest", "image");
    expect(status.status).toBe(403);
    expect(status.body.authenticated).toBe(false);
    expect(status.body.csrfToken).toBeUndefined();
    // 矛盾要求は共有ストア（DB）へ到達しない
    expect(schemaChecks).toBe(0);
    // 正規 same-origin fetch は従来どおり通る
    const ok = await request(app).post("/api/owner/session/login")
      .set("Origin", ORIGIN).set("Sec-Fetch-Site", "same-origin")
      .set("Sec-Fetch-Mode", "cors").set("Sec-Fetch-Dest", "empty").send({ passphrase: PASSPHRASE });
    expect(ok.status).toBe(200);
  });
  // 外部8.42→7.55/10重大2是正（P0）: 認証入口ではAPP_URL例外を
  // 一切適用しない。ブラウザ越境（Sec-Fetch cross-site）だけでなく
  // ヘッダ無し＋APP_URL Origin明示（正パスフレーズでも）403で
  // ストア未到達・セッション未発行。APP_URL http降格も403。
  it("common-guard equivalence: APP_URL cross-host browser request is blocked before store", async () => {
    let schemaChecks = 0;
    const inner = new InMemoryOwnerSessionStore();
    const counting: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, e) => inner.revoke(h, e),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => { schemaChecks++; return true; },
    };
    const app = createOriginApp(env({ APP_URL: "https://app.example" }), { ownerSessionStore: counting });
    const login = await request(app).post("/api/owner/session/login")
      .set("Origin", "https://app.example").set("Sec-Fetch-Site", "cross-site")
      .set("Sec-Fetch-Mode", "cors").set("Sec-Fetch-Dest", "empty")
      .send({ passphrase: PASSPHRASE });
    expect(login.status).toBe(403);
    expect(login.headers["set-cookie"]).toBeUndefined();
    const status = await request(app).get("/api/owner/session/status")
      .set("Origin", "https://app.example").set("Sec-Fetch-Site", "cross-site");
    expect(status.status).toBe(403);
    expect(status.body.csrfToken).toBeUndefined();
    expect(schemaChecks).toBe(0);
    // ヘッダ無し＋APP_URL https Origin: 例外排除により正パスフレーズでも403
    const headerless = await request(app).post("/api/owner/session/login")
      .set("Origin", "https://app.example").send({ passphrase: PASSPHRASE });
    expect(headerless.status).toBe(403);
    expect(headerless.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
    expect(headerless.headers["set-cookie"]).toBeUndefined();
    // logout/statusも同じくAPP_URL例外なし（statusはcsrfTokenを返さない）
    const logout = await request(app).post("/api/owner/session/logout")
      .set("Origin", "https://app.example").send({});
    expect(logout.status).toBe(403);
    const headerlessStatus = await request(app).get("/api/owner/session/status")
      .set("Origin", "https://app.example");
    expect(headerlessStatus.status).toBe(403);
    expect(headerlessStatus.body.csrfToken).toBeUndefined();
    // 全て共有ストア（DB）へ到達しない
    expect(schemaChecks).toBe(0);
  });

  it("common-guard equivalence: APP_URL http downgrade is not an exception", async () => {
    const app = appWithStore({ APP_URL: "http://app.example" });
    const res = await request(app).post("/api/owner/session/login")
      .set("Origin", "http://app.example").send({ passphrase: PASSPHRASE });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("common-guard equivalence: non-serialized Origin (path/userinfo) is blocked", async () => {
    const app = appWithStore();
    for (const bad of [`${ORIGIN}/path`, "http://user@127.0.0.1"]) {
      const res = await request(app).post("/api/owner/session/login").set("Origin", bad).send({ passphrase: PASSPHRASE });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
    }
  });
});

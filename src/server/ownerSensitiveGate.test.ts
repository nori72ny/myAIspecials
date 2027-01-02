import request from "supertest";
import { describe, expect, it } from "vitest";
import { createOriginApp } from "./createOriginApp.js";
import {
  hashOwnerPassphrase,
  issueOwnerSession,
  ownerCsrfToken,
  ownerSidHash,
  readOwnerAuthConfig,
  serializeOwnerSessionCookie,
} from "./ownerSessionAuth.js";
import { InMemoryOwnerSessionStore, type OwnerSessionSharedStore } from "./ownerSessionSharedStore.js";

/**
 * S3/S4影配線ゲート: browser-approval／interop session発行口への
 * 所有者セッション認可＋再認証15分＋CSRF。既定OFFでは不介入、
 * ONでは前提不足・未認証・失効・CSRF不一致・再認証超過をすべて拒否する。
 */
const STORED_HASH = hashOwnerPassphrase(`test-only-generated-${"passphrase"}-0123456789`, Buffer.alloc(16, 7));
const ORIGIN = "http://127.0.0.1";
const BROWSER_APPROVAL = "/api/agent/v3/browser-approval";
const INTEROP_SESSION = "/api/interop/v1/session";

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    APP_URL: ORIGIN,
    ORIGIN_OWNER_AUTH_ENABLED: "true",
    ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE: "true",
    ORIGIN_OWNER_SESSION_SECRET: `test-owner-session-${"secret"}-0123456789abcdef`,
    ORIGIN_OWNER_PASSPHRASE_SCRYPT: STORED_HASH,
    ORIGIN_AGENT_APPROVAL_SECRET: `test-approval-${"secret"}-0123456789abcdef00`,
    ORIGIN_INTEROP_SECRET: `test-interop-${"secret"}-0123456789abcdef000`,
    ORIGIN_BROWSER_APPROVAL_ENABLED: "true",
    ORIGIN_INTEROP_SESSION_ENABLED: "true",
    ...overrides,
  } as NodeJS.ProcessEnv;
}

/** 実DBの代わりにkindだけpostgresを名乗る共有ストア（失効共有の再現用）。 */
function fakePostgresStore(inner = new InMemoryOwnerSessionStore()): OwnerSessionSharedStore {
  return {
    kind: "postgres",
    revoke: (sidHash, expiresAtMs) => inner.revoke(sidHash, expiresAtMs),
    isRevoked: (sidHash, nowMs) => inner.isRevoked(sidHash, nowMs),
    hitLoginAttempt: (keyHash, limit, windowMs, nowMs) => inner.hitLoginAttempt(keyHash, limit, windowMs, nowMs),
    verifySchema: async () => true,
  };
}

function session(e: NodeJS.ProcessEnv, issuedAt = Date.now()) {
  const config = readOwnerAuthConfig(e);
  if (!config) throw new Error("test config must parse");
  const { token, payload } = issueOwnerSession(config, issuedAt);
  return {
    cookie: serializeOwnerSessionCookie(token, 3600).split(";")[0],
    csrf: ownerCsrfToken(config, payload.sid),
    payload,
  };
}

describe("owner sensitive gate (S3/S4 shadow, default OFF)", () => {
  it("default OFF: gate does not intervene; existing disabled switches still fail closed", async () => {
    const off = createOriginApp(env({
      ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE: undefined,
      ORIGIN_BROWSER_APPROVAL_ENABLED: undefined,
      ORIGIN_INTEROP_SESSION_ENABLED: undefined,
    }), { ownerSessionStore: fakePostgresStore() });
    const approval = await request(off).post(BROWSER_APPROVAL).set("Origin", ORIGIN).send({});
    expect(approval.status).toBe(503);
    expect(approval.body.code).toBe("AGENT_BROWSER_APPROVAL_DISABLED");
    const interop = await request(off).post(INTEROP_SESSION).set("Origin", ORIGIN).send({});
    expect(interop.status).toBe(503);
    expect(interop.body.code).toBe("INTEROP_SESSION_DISABLED");
  });

  it("non-exact switch values keep the gate OFF (existing behavior unchanged)", async () => {
    for (const value of ["TRUE", " true", "true ", "1", "yes", ""]) {
      const app = createOriginApp(env({ ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE: value }),
        { ownerSessionStore: fakePostgresStore() });
      // ゲートOFFなら未認証でも下流ハンドラへ届き、confirm欠落の400になる。
      const res = await request(app).post(BROWSER_APPROVAL).set("Origin", ORIGIN).send({});
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("AGENT_CONFIRMATION_REQUIRED");
    }
  });

  it("ON but owner auth disabled or unconfigured: 503 fail-closed on both minting paths", async () => {
    const disabled = createOriginApp(env({ ORIGIN_OWNER_AUTH_ENABLED: undefined }),
      { ownerSessionStore: fakePostgresStore() });
    for (const path of [BROWSER_APPROVAL, INTEROP_SESSION]) {
      const res = await request(disabled).post(path).set("Origin", ORIGIN).send({});
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("OWNER_AUTH_DISABLED");
    }
    const unconfigured = createOriginApp(env({ ORIGIN_OWNER_SESSION_SECRET: undefined }),
      { ownerSessionStore: fakePostgresStore() });
    const res = await request(unconfigured).post(BROWSER_APPROVAL).set("Origin", ORIGIN).send({});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("OWNER_AUTH_NOT_CONFIGURED");
  });

  it("ON with in-memory store: 503 even with a valid fresh session (revocation must be shared)", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: new InMemoryOwnerSessionStore() });
    const s = session(e);
    const res = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("OWNER_AUTH_STORE_UNAVAILABLE");
  });

  it("ON: cross-origin, missing, tampered and duplicate cookies are rejected", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore() });
    const s = session(e);
    const cross = await request(app).post(BROWSER_APPROVAL).set("Origin", "https://evil.example")
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe("CROSS_ORIGIN_REQUEST_BLOCKED");
    const missing = await request(app).post(BROWSER_APPROVAL).set("Origin", ORIGIN).send({ confirm: true });
    expect(missing.status).toBe(401);
    expect(missing.body.code).toBe("OWNER_AUTH_REQUIRED");
    const tampered = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", "__Host-origin-owner=abc.def").send({});
    expect(tampered.status).toBe(401);
    expect(tampered.body.code).toBe("OWNER_AUTH_REQUIRED");
    const duplicate = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", `${s.cookie}; ${s.cookie}`).set("x-origin-csrf", s.csrf).send({});
    expect(duplicate.status).toBe(401);
    expect(duplicate.body.code).toBe("OWNER_AUTH_REQUIRED");
  });

  it("ON: revoked session and store failure are rejected (401 / 503)", async () => {
    const e = env();
    const inner = new InMemoryOwnerSessionStore();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore(inner) });
    const s = session(e);
    await inner.revoke(ownerSidHash(s.payload.sid), s.payload.exp);
    const revoked = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({});
    expect(revoked.status).toBe(401);
    expect(revoked.body.code).toBe("OWNER_AUTH_REQUIRED");

    const broken: OwnerSessionSharedStore = {
      kind: "postgres",
      async revoke() { throw new Error("down"); },
      async isRevoked() { throw new Error("down"); },
      async hitLoginAttempt() { throw new Error("down"); },
      async verifySchema() { return true; },
    };
    const brokenApp = createOriginApp(e, { ownerSessionStore: broken });
    const failed = await request(brokenApp).post(BROWSER_APPROVAL).set("Origin", ORIGIN)
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe("OWNER_AUTH_STORE_UNAVAILABLE");
  });

  it("ON: missing, wrong and other-session CSRF tokens are 403", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore() });
    const s = session(e);
    const other = session(e);
    for (const csrf of [undefined, "wrong-token", other.csrf]) {
      const req = request(app).post(INTEROP_SESSION).set("Origin", ORIGIN).set("Cookie", s.cookie);
      if (csrf) req.set("x-origin-csrf", csrf);
      const res = await req.send({});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("OWNER_AUTH_CSRF_REQUIRED");
    }
  });

  it("ON: auth older than 15 minutes requires re-authentication; 14 minutes passes", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore() });
    const stale = session(e, Date.now() - 16 * 60_000);
    const staleRes = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", stale.cookie).set("x-origin-csrf", stale.csrf).send({});
    expect(staleRes.status).toBe(401);
    expect(staleRes.body.code).toBe("OWNER_AUTH_REAUTH_REQUIRED");
    const fresh = session(e, Date.now() - 14 * 60_000);
    const freshRes = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", fresh.cookie).set("x-origin-csrf", fresh.csrf).send({});
    expect(freshRes.status).toBe(201);
  });

  it("ON: fresh session + CSRF passes both minting paths", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore() });
    const s = session(e);
    const interop = await request(app).post(INTEROP_SESSION).set("Origin", ORIGIN)
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({});
    expect(interop.status).toBe(201);
    expect(typeof interop.body.token).toBe("string");
    // browser-approvalはゲート通過後、下流のplan capability検証で落ちる形で通過を確認する。
    const approval = await request(app).post(BROWSER_APPROVAL).set("Origin", ORIGIN)
      .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf)
      .send({ confirm: true, runId: "run-test", planToken: "invalid", steps: [] });
    expect(approval.body.code).not.toMatch(/^OWNER_AUTH_/);
  });

  it("ON: non-target paths keep their own authentication (bearer / operator / health)", async () => {
    const e = env();
    const app = createOriginApp(e, { ownerSessionStore: fakePostgresStore() });
    const health = await request(app).get("/health");
    expect(health.status).toBe(200);
    const interopRequest = await request(app).post("/api/interop/v1/requests")
      .set("Origin", ORIGIN).send({});
    expect(interopRequest.status).toBe(401);
    expect(interopRequest.body.code).toBe("AUTH_REQUIRED");
    const operatorApproval = await request(app).post("/api/agent/v3/approval")
      .set("Origin", ORIGIN).send({});
    expect(operatorApproval.body.code).not.toMatch(/^OWNER_AUTH_/);
  });

  it("ON with schema not applied: 503 OWNER_AUTH_SCHEMA_NOT_APPLIED on both minting paths", async () => {
    const e = env();
    const inner = new InMemoryOwnerSessionStore();
    const unapplied: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, exp) => inner.revoke(h, exp),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => false,
    };
    const app = createOriginApp(e, { ownerSessionStore: unapplied });
    const s = session(e);
    for (const path of [BROWSER_APPROVAL, INTEROP_SESSION]) {
      const res = await request(app).post(path).set("Origin", ORIGIN)
        .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("OWNER_AUTH_SCHEMA_NOT_APPLIED");
    }
  });

  it("common-guard equivalence: contradictory fetch-metadata blocks minting before store", async () => {
    const e = env();
    let schemaChecks = 0;
    const inner = new InMemoryOwnerSessionStore();
    const counting: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, exp) => inner.revoke(h, exp),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => { schemaChecks++; return true; },
    };
    const app = createOriginApp(e, { ownerSessionStore: counting });
    const s = session(e);
    for (const path of [BROWSER_APPROVAL, INTEROP_SESSION]) {
      const res = await request(app).post(path).set("Origin", ORIGIN)
        .set("Sec-Fetch-Site", "cross-site")
        .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
    }
    expect(schemaChecks).toBe(0);
  });

  // 外部8.42→7.55/10重大2是正（P0）: 発行口でもAPP_URL例外を一切
  // 適用しない。ヘッダ無し＋APP_URL Origin明示は、有効セッション＋
  // CSRFがあっても403でストア未到達（越境Originでの発行を許さない）。
  it("common-guard equivalence: APP_URL cross-host Origin blocks minting before store", async () => {
    const e = env({ APP_URL: "https://app.example" });
    let schemaChecks = 0;
    const inner = new InMemoryOwnerSessionStore();
    const counting: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, exp) => inner.revoke(h, exp),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => { schemaChecks++; return true; },
    };
    const app = createOriginApp(e, { ownerSessionStore: counting });
    const s = session(e);
    for (const path of [BROWSER_APPROVAL, INTEROP_SESSION]) {
      const res = await request(app).post(path).set("Origin", "https://app.example")
        .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("OWNER_AUTH_ORIGIN_REQUIRED");
    }
    expect(schemaChecks).toBe(0);
  });

  // 外部8.42/10是正: 発行口でもAPP_URL http降格は例外にならない。
  // 有効セッション＋CSRFがあっても403で、ストア照会へ到達しない。
  it("common-guard equivalence: APP_URL http downgrade blocks minting before store", async () => {
    const e = env({ APP_URL: "http://app.example" });
    let schemaChecks = 0;
    const inner = new InMemoryOwnerSessionStore();
    const counting: OwnerSessionSharedStore = {
      kind: "postgres",
      revoke: (h, exp) => inner.revoke(h, exp),
      isRevoked: (h, n) => inner.isRevoked(h, n),
      hitLoginAttempt: (h, l, w, n) => inner.hitLoginAttempt(h, l, w, n),
      verifySchema: async () => { schemaChecks++; return true; },
    };
    const app = createOriginApp(e, { ownerSessionStore: counting });
    const s = session(e);
    for (const path of [BROWSER_APPROVAL, INTEROP_SESSION]) {
      const res = await request(app).post(path).set("Origin", "http://app.example")
        .set("Cookie", s.cookie).set("x-origin-csrf", s.csrf).send({ confirm: true });
      expect(res.status).toBe(403);
      // v3は前段の共通ガード、interopはゲート本体が先に塞ぐ
      expect(["CROSS_ORIGIN_REQUEST_BLOCKED", "OWNER_AUTH_ORIGIN_REQUIRED"]).toContain(res.body.code);
    }
    expect(schemaChecks).toBe(0);
  });
});

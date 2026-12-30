import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  OWNER_SESSION_ABSOLUTE_MS,
  OWNER_SESSION_TTL_MS,
  hashOwnerPassphrase,
  isFreshOwnerAuth,
  isOwnerSessionRevoked,
  revokeOwnerSession,
  shouldRenewOwnerSession,
  issueOwnerSession,
  ownerAuthShadowEnabled,
  ownerCsrfToken,
  ownerLoginAttemptKey,
  readOwnerAuthConfig,
  readOwnerSessionCookie,
  renewOwnerSession,
  serializeOwnerSessionCookie,
  verifyOwnerCsrfToken,
  verifyOwnerPassphrase,
  verifyOwnerSession,
} from "./ownerSessionAuth.js";

const PASSPHRASE = "test-only-generated-passphrase-0123456789";
const SIGNING = "test-only-signing-secret-0123456789abcdef";
const STORED_HASH = hashOwnerPassphrase(PASSPHRASE, Buffer.alloc(16, 7));
function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    ORIGIN_OWNER_AUTH_ENABLED: "true",
    ORIGIN_OWNER_SESSION_SECRET: SIGNING,
    ORIGIN_OWNER_PASSPHRASE_SCRYPT: STORED_HASH,
    ...overrides,
  } as NodeJS.ProcessEnv;
}
const NOW = 1_800_000_000_000;

describe("ownerSessionAuth (shadow)", () => {
  it("shadow switch is exact 'true' only", () => {
    expect(ownerAuthShadowEnabled(env())).toBe(true);
    expect(ownerAuthShadowEnabled(env({ ORIGIN_OWNER_AUTH_ENABLED: "1" }))).toBe(false);
    expect(ownerAuthShadowEnabled({} as NodeJS.ProcessEnv)).toBe(false);
  });
  it("config is fail-closed and rejects key reuse", () => {
    expect(readOwnerAuthConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_SESSION_SECRET: "short" }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: "zz" }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_AGENT_OPERATOR_SECRET: SIGNING }))).toBeNull();
    expect(readOwnerAuthConfig(env())).not.toBeNull();
  });
  it("passphrase verifies against hash only", { timeout: 60_000 }, () => {
    const config = readOwnerAuthConfig(env())!;
    expect(verifyOwnerPassphrase(config, PASSPHRASE)).toBe(true);
    expect(verifyOwnerPassphrase(config, "wrong")).toBe(false);
    expect(verifyOwnerPassphrase(config, undefined)).toBe(false);
  });
  it("issue then verify; tampering and expiry rejected", () => {
    const config = readOwnerAuthConfig(env())!;
    const { token, payload } = issueOwnerSession(config, NOW);
    expect(payload.exp - NOW).toBe(OWNER_SESSION_TTL_MS);
    expect(verifyOwnerSession(config, token, NOW + 1000)?.sid).toBe(payload.sid);
    expect(verifyOwnerSession(config, `${token}x`, NOW)).toBeNull();
    expect(verifyOwnerSession(config, token, NOW + OWNER_SESSION_TTL_MS + 1)).toBeNull();
    expect(verifyOwnerSession(config, undefined, NOW)).toBeNull();
  });
  it("sliding renewal keeps authAt and stops at absolute cap", () => {
    const config = readOwnerAuthConfig(env())!;
    const { payload } = issueOwnerSession(config, NOW);
    const renewed = renewOwnerSession(config, payload, NOW + OWNER_SESSION_ABSOLUTE_MS - 1000)!;
    expect(renewed.payload.authAt).toBe(NOW);
    expect(renewed.payload.exp).toBe(NOW + OWNER_SESSION_ABSOLUTE_MS);
    expect(renewOwnerSession(config, payload, NOW + OWNER_SESSION_ABSOLUTE_MS)).toBeNull();
  });
  it("previous key verifies during rotation only", () => {
    const oldConfig = readOwnerAuthConfig(env())!;
    const { token } = issueOwnerSession(oldConfig, NOW);
    const rotated = readOwnerAuthConfig(env({
      ORIGIN_OWNER_SESSION_SECRET: "test-only-new-signing-secret-0123456789",
      ORIGIN_OWNER_SESSION_SECRET_PREVIOUS: SIGNING,
    }))!;
    expect(verifyOwnerSession(rotated, token, NOW)).not.toBeNull();
    const noPrevious = readOwnerAuthConfig(env({
      ORIGIN_OWNER_SESSION_SECRET: "test-only-new-signing-secret-0123456789",
    }))!;
    expect(verifyOwnerSession(noPrevious, token, NOW)).toBeNull();
  });
  it("fresh-auth window for important operations (re-auth)", () => {
    const config = readOwnerAuthConfig(env())!;
    const { payload } = issueOwnerSession(config, NOW);
    expect(isFreshOwnerAuth(payload, NOW + 10 * 60 * 1000)).toBe(true);
    expect(isFreshOwnerAuth(payload, NOW + 16 * 60 * 1000)).toBe(false);
  });
  it("csrf token is bound to sid", () => {
    const config = readOwnerAuthConfig(env())!;
    const token = ownerCsrfToken(config, "sid-0123456789abcdef");
    expect(verifyOwnerCsrfToken(config, "sid-0123456789abcdef", token)).toBe(true);
    expect(verifyOwnerCsrfToken(config, "other-sid-0123456789", token)).toBe(false);
  });
  it("switch rejects look-alike values (default OFF proof)", () => {
    for (const v of ["TRUE", " true", "true ", "1", "yes", "on", ""]) {
      expect(ownerAuthShadowEnabled(env({ ORIGIN_OWNER_AUTH_ENABLED: v }))).toBe(false);
    }
  });
  it("config rejects invalid previous secret and uppercase hash", () => {
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_SESSION_SECRET_PREVIOUS: "short" }))).toBeNull();
    const upper = env().ORIGIN_OWNER_PASSPHRASE_SCRYPT!.replace(/[0-9a-f]{128}$/, (h) => h.toUpperCase());
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: upper }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_INTEROP_SECRET: SIGNING }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_AGENT_APPROVAL_SECRET: SIGNING }))).toBeNull();
  });
  it("passphrase rejects non-string, empty and oversized input", { timeout: 60_000 }, () => {
    const config = readOwnerAuthConfig(env())!;
    expect(verifyOwnerPassphrase(config, "")).toBe(false);
    expect(verifyOwnerPassphrase(config, 12345)).toBe(false);
    expect(verifyOwnerPassphrase(config, null)).toBe(false);
    expect(verifyOwnerPassphrase(config, "x".repeat(513))).toBe(false);
  });
  it("token rejects malformed, future-issued and over-absolute-cap payloads", () => {
    const config = readOwnerAuthConfig(env())!;
    const { token } = issueOwnerSession(config, NOW);
    expect(verifyOwnerSession(config, "no-dot", NOW)).toBeNull();
    expect(verifyOwnerSession(config, "a.b.c", NOW)).toBeNull();
    expect(verifyOwnerSession(config, "x".repeat(2049), NOW)).toBeNull();
    expect(verifyOwnerSession(config, token, NOW - 60_000)).toBeNull();
  });
  it("cookie reader rejects empty and oversized values", () => {
    expect(readOwnerSessionCookie("__Host-origin-owner=")).toBeUndefined();
    expect(readOwnerSessionCookie(`__Host-origin-owner=${"x".repeat(2049)}`)).toBeUndefined();
    expect(readOwnerSessionCookie("other=1")).toBeUndefined();
  });
  it("legacy fixed-salt hash format is rejected (fail-closed)", { timeout: 60_000 }, () => {
    const legacy = "ab".repeat(64);
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: legacy }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: hashOwnerPassphrase(PASSPHRASE, Buffer.alloc(8, 1)) }))).toBeNull();
  });
  it("random salt: same passphrase hashes differ, both verify", { timeout: 60_000 }, () => {
    const a = hashOwnerPassphrase(PASSPHRASE);
    const b = hashOwnerPassphrase(PASSPHRASE);
    expect(a).not.toBe(b);
    expect(verifyOwnerPassphrase(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: a }))!, PASSPHRASE)).toBe(true);
    expect(verifyOwnerPassphrase(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: b }))!, PASSPHRASE)).toBe(true);
  });
  it("epoch bump revokes all sessions; invalid epoch is fail-closed", () => {
    const config = readOwnerAuthConfig(env())!;
    const { token } = issueOwnerSession(config, NOW);
    const bumped = readOwnerAuthConfig(env({ ORIGIN_OWNER_SESSION_EPOCH: "1" }))!;
    expect(verifyOwnerSession(bumped, token, NOW)).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_SESSION_EPOCH: "-1" }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_SESSION_EPOCH: "x" }))).toBeNull();
  });
  it("revoked sid is rejected even before expiry (logout replay)", () => {
    const config = readOwnerAuthConfig(env())!;
    const { token, payload } = issueOwnerSession(config, NOW);
    revokeOwnerSession(payload, NOW);
    expect(isOwnerSessionRevoked(payload.sid, NOW)).toBe(true);
    expect(verifyOwnerSession(config, token, NOW + 1000)).toBeNull();
  });
  it("sliding renewal boundary: half TTL and absolute cap", () => {
    const config = readOwnerAuthConfig(env())!;
    const { payload } = issueOwnerSession(config, NOW);
    expect(shouldRenewOwnerSession(payload, NOW)).toBe(false);
    expect(shouldRenewOwnerSession(payload, NOW + OWNER_SESSION_TTL_MS / 2 + 1)).toBe(true);
    expect(shouldRenewOwnerSession(payload, NOW + OWNER_SESSION_ABSOLUTE_MS)).toBe(false);
  });
  it("cookie attributes and duplicate rejection", () => {
    const cookie = serializeOwnerSessionCookie("abc.def", 604800);
    expect(cookie).toContain("__Host-origin-owner=abc.def");
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Strict");
    expect(readOwnerSessionCookie("__Host-origin-owner=abc.def; other=1")).toBe("abc.def");
    expect(readOwnerSessionCookie("__Host-origin-owner=a; __Host-origin-owner=b")).toBeUndefined();
    expect(readOwnerSessionCookie(undefined)).toBeUndefined();
  });
  it("login attempt key is keyed HMAC, not a plain IP hash (M-04)", () => {
    const config = readOwnerAuthConfig(env())!;
    const ip = "203.0.113.7";
    const key = ownerLoginAttemptKey(config, "ip", ip);
    // ストアのキー形式（hex64）は維持する
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    // 決定的（同じIPは同じ窓で同じキーに数えられる）
    expect(ownerLoginAttemptKey(config, "ip", ip)).toBe(key);
    // 素のSHA-256（旧v1形式・プレフィックスなし）とは一致しない。
    // DBだけ漏れてもIP候補をハッシュ照合で特定できない。
    const plainV1 = createHash("sha256").update(`origin.owner.attempt.v1:ip:${ip}`).digest("hex");
    const plainBare = createHash("sha256").update(ip).digest("hex");
    expect(key).not.toBe(plainV1);
    expect(key).not.toBe(plainBare);
    // 鍵が違えば同じIPでもキーは変わる（鍵なし照合不可の固定）
    const other = readOwnerAuthConfig(env({
      ORIGIN_OWNER_SESSION_SECRET: "other-test-signing-secret-0123456789abcdef",
    }))!;
    expect(ownerLoginAttemptKey(other, "ip", ip)).not.toBe(key);
    // 種別・値が違えばキーも違う（IP別と全体が混ざらない）
    expect(ownerLoginAttemptKey(config, "global", "owner-login")).not.toBe(key);
    expect(ownerLoginAttemptKey(config, "ip", "203.0.113.8")).not.toBe(key);
  });
});

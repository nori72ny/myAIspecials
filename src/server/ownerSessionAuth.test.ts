import { scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  OWNER_SESSION_ABSOLUTE_MS,
  OWNER_SESSION_TTL_MS,
  isFreshOwnerAuth,
  issueOwnerSession,
  ownerAuthShadowEnabled,
  ownerCsrfToken,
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
function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    ORIGIN_OWNER_AUTH_ENABLED: "true",
    ORIGIN_OWNER_SESSION_SECRET: SIGNING,
    ORIGIN_OWNER_PASSPHRASE_SCRYPT: scryptSync(PASSPHRASE, "origin.owner.passphrase.v1", 64, { N: 16384, r: 8, p: 1 }).toString("hex"),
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
  it("passphrase verifies against hash only", () => {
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
    const upper = env().ORIGIN_OWNER_PASSPHRASE_SCRYPT!.toUpperCase();
    expect(readOwnerAuthConfig(env({ ORIGIN_OWNER_PASSPHRASE_SCRYPT: upper }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_INTEROP_SECRET: SIGNING }))).toBeNull();
    expect(readOwnerAuthConfig(env({ ORIGIN_AGENT_APPROVAL_SECRET: SIGNING }))).toBeNull();
  });
  it("passphrase rejects non-string, empty and oversized input", () => {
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
  it("cookie attributes and duplicate rejection", () => {
    const cookie = serializeOwnerSessionCookie("abc.def", 604800);
    expect(cookie).toContain("__Host-origin-owner=abc.def");
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Strict");
    expect(readOwnerSessionCookie("__Host-origin-owner=abc.def; other=1")).toBe("abc.def");
    expect(readOwnerSessionCookie("__Host-origin-owner=a; __Host-origin-owner=b")).toBeUndefined();
    expect(readOwnerSessionCookie(undefined)).toBeUndefined();
  });
});

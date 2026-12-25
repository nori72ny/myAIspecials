import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * 本物認証（所有者セッションCookie）認証コア — 影配線スライスS1。
 * 設計: AUTH_DESIGN候補A（2026-12-24）。既定OFFで、必須化はしない。
 * ログイン秘密は生成秘密のscryptハッシュのみ保持し、平文は置かない。
 * セッションはスライディング7日・初回認証から絶対上限30日。
 * CSRFとの関係: CookieはSameSite=Strictが第一防御、sid束縛CSRFトークン
 * （x-origin-csrfヘッダ）が第二、同一Origin完全一致が第三。CSRF全メソッド
 * ゲート（ORIGIN_CSRF_ALL_METHODS、既定OFF）とは独立で、両方ONの最終確認は
 * 必須化段階で行う。CSRFゲート単独では未認証連鎖は塞がらない。
 */
export const OWNER_SESSION_COOKIE = "__Host-origin-owner";
export const OWNER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const OWNER_SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
export const OWNER_REAUTH_MAX_AGE_MS = 15 * 60 * 1000;
const MIN_SECRET_BYTES = 32;
const MAX_TOKEN_LENGTH = 2048;
const CLOCK_SKEW_MS = 30_000;

export interface OwnerAuthConfig {
  signing: Buffer;
  previous: Buffer | null;
  passHash: Buffer;
}
export interface OwnerSessionPayload {
  v: 1;
  kind: "owner-session";
  sid: string;
  iat: number;
  authAt: number;
  exp: number;
}

/** 影配線スイッチ。正確な 'true' のみ有効（既定OFF）。 */
export function ownerAuthShadowEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_OWNER_AUTH_ENABLED === "true";
}

function secretBytes(value: string | undefined): Buffer | null {
  if (typeof value !== "string") return null;
  const bytes = Buffer.from(value, "utf8");
  return bytes.length >= MIN_SECRET_BYTES ? bytes : null;
}

/** fail-closed: 未構成・不正形式・鍵分離違反はすべて null（呼び出し側は503）。 */
export function readOwnerAuthConfig(env: NodeJS.ProcessEnv): OwnerAuthConfig | null {
  const signing = secretBytes(env.ORIGIN_OWNER_SESSION_SECRET);
  const previousRaw = env.ORIGIN_OWNER_SESSION_SECRET_PREVIOUS;
  const previous = previousRaw === undefined ? null : secretBytes(previousRaw);
  if (previousRaw !== undefined && !previous) return null;
  const passHashHex = env.ORIGIN_OWNER_PASSPHRASE_SCRYPT;
  if (!signing || typeof passHashHex !== "string" || !/^[0-9a-f]{128}$/.test(passHashHex)) return null;
  for (const other of [env.ORIGIN_AGENT_OPERATOR_SECRET, env.ORIGIN_AGENT_APPROVAL_SECRET, env.ORIGIN_INTEROP_SECRET]) {
    const candidate = secretBytes(other);
    if (candidate && candidate.length === signing.length && timingSafeEqual(candidate, signing)) return null;
  }
  return { signing, previous, passHash: Buffer.from(passHashHex, "hex") };
}

export function verifyOwnerPassphrase(config: OwnerAuthConfig, presented: unknown): boolean {
  if (typeof presented !== "string" || presented.length === 0 || presented.length > 512) return false;
  const digest = scryptSync(presented, "origin.owner.passphrase.v1", 64, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(digest, config.passHash);
}

function sign(encoded: string, key: Buffer): string {
  return createHmac("sha256", key).update(encoded).digest("base64url");
}
function encodePayload(payload: OwnerSessionPayload, key: Buffer): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, key)}`;
}

export function issueOwnerSession(
  config: OwnerAuthConfig,
  now: number,
  sid: string = randomBytes(16).toString("base64url"),
): { token: string; payload: OwnerSessionPayload } {
  const payload: OwnerSessionPayload = {
    v: 1, kind: "owner-session", sid, iat: now, authAt: now, exp: now + OWNER_SESSION_TTL_MS,
  };
  return { token: encodePayload(payload, config.signing), payload };
}

/** スライディング更新。sidとauthAtを維持し、絶対上限を超えたら null。 */
export function renewOwnerSession(
  config: OwnerAuthConfig,
  payload: OwnerSessionPayload,
  now: number,
): { token: string; payload: OwnerSessionPayload } | null {
  if (now >= payload.authAt + OWNER_SESSION_ABSOLUTE_MS) return null;
  const next: OwnerSessionPayload = {
    ...payload, iat: now,
    exp: Math.min(now + OWNER_SESSION_TTL_MS, payload.authAt + OWNER_SESSION_ABSOLUTE_MS),
  };
  return { token: encodePayload(next, config.signing), payload: next };
}

export function verifyOwnerSession(
  config: OwnerAuthConfig,
  token: string | undefined,
  now: number,
): OwnerSessionPayload | null {
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const presented = Buffer.from(signature, "utf8");
  const keys = config.previous ? [config.signing, config.previous] : [config.signing];
  const signatureOk = keys.some((key) => {
    const expected = Buffer.from(sign(encoded, key), "utf8");
    return expected.length === presented.length && timingSafeEqual(expected, presented);
  });
  if (!signatureOk) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<OwnerSessionPayload>;
    if (parsed.v !== 1 || parsed.kind !== "owner-session") return null;
    if (typeof parsed.sid !== "string" || parsed.sid.length < 16 || parsed.sid.length > 64) return null;
    if (typeof parsed.iat !== "number" || typeof parsed.authAt !== "number" || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= now || parsed.iat > now + CLOCK_SKEW_MS || parsed.authAt > now + CLOCK_SKEW_MS) return null;
    if (parsed.exp > parsed.authAt + OWNER_SESSION_ABSOLUTE_MS + CLOCK_SKEW_MS) return null;
    return parsed as OwnerSessionPayload;
  } catch {
    return null;
  }
}

/** 重要操作の再認証判定: 初回認証から15分以内のみ「新しい」とみなす。 */
export function isFreshOwnerAuth(
  payload: OwnerSessionPayload,
  now: number,
  maxAgeMs: number = OWNER_REAUTH_MAX_AGE_MS,
): boolean {
  return now - payload.authAt <= maxAgeMs && payload.authAt <= now + CLOCK_SKEW_MS;
}

export function ownerCsrfToken(config: OwnerAuthConfig, sid: string): string {
  return createHmac("sha256", config.signing).update(`origin.owner.csrf.v1:${sid}`).digest("base64url");
}
export function verifyOwnerCsrfToken(config: OwnerAuthConfig, sid: string, presented: unknown): boolean {
  if (typeof presented !== "string") return false;
  const expected = Buffer.from(ownerCsrfToken(config, sid), "utf8");
  const got = Buffer.from(presented, "utf8");
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function serializeOwnerSessionCookie(token: string, maxAgeSeconds: number): string {
  return `${OWNER_SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}
export function expiredOwnerSessionCookie(): string {
  return `${OWNER_SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
/** Cookie重複は曖昧なため拒否（MCP所有者セッションと同じ作法）。 */
export function readOwnerSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader || cookieHeader.length > 16_384) return undefined;
  const prefix = `${OWNER_SESSION_COOKIE}=`;
  const values = cookieHeader.split(";").map((value) => value.trim()).filter((value) => value.startsWith(prefix));
  if (values.length !== 1) return undefined;
  const value = values[0].slice(prefix.length);
  return value.length > 0 && value.length <= MAX_TOKEN_LENGTH ? value : undefined;
}

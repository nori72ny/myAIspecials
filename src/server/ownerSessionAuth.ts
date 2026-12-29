import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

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
  passSalt: Buffer;
  passHash: Buffer;
  /** 全セッション一括失効用。値を上げると旧epochのトークンは全て無効。 */
  epoch: number;
}
export interface OwnerSessionPayload {
  v: 1;
  kind: "owner-session";
  sid: string;
  iat: number;
  authAt: number;
  exp: number;
  epoch: number;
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
  // v2形式のみ受理: scrypt$v2$N=131072,r=8,p=1$<ランダムソルトbase64url>$<hash hex128>
  // 固定ソルトの旧形式（hexのみ）は受理しない（fail-closed。再登録が必要）。
  const stored = env.ORIGIN_OWNER_PASSPHRASE_SCRYPT;
  const match = typeof stored === "string"
    ? /^scrypt\$v2\$N=131072,r=8,p=1\$([A-Za-z0-9_-]{22,43})\$([0-9a-f]{128})$/.exec(stored)
    : null;
  if (!signing || !match) return null;
  const passSalt = Buffer.from(match[1], "base64url");
  if (passSalt.length < 16 || passSalt.length > 32) return null;
  const epochRaw = env.ORIGIN_OWNER_SESSION_EPOCH;
  if (epochRaw !== undefined && !/^(0|[1-9][0-9]{0,9})$/.test(epochRaw)) return null;
  const epoch = epochRaw === undefined ? 0 : Number(epochRaw);
  for (const other of [env.ORIGIN_AGENT_OPERATOR_SECRET, env.ORIGIN_AGENT_APPROVAL_SECRET, env.ORIGIN_INTEROP_SECRET]) {
    const candidate = secretBytes(other);
    if (candidate && candidate.length === signing.length && timingSafeEqual(candidate, signing)) return null;
  }
  return { signing, previous, passSalt, passHash: Buffer.from(match[2], "hex"), epoch };
}

const SCRYPT_PARAMS = { N: 131072, r: 8, p: 1, maxmem: 268_435_456 } as const;

/** 登録用: ランダムソルト付きv2形式文字列を生成する（平文は保持しない）。 */
export function hashOwnerPassphrase(passphrase: string, salt: Buffer = randomBytes(16)): string {
  const digest = scryptSync(passphrase, salt, 64, SCRYPT_PARAMS);
  return `scrypt$v2$N=131072,r=8,p=1$${salt.toString("base64url")}$${digest.toString("hex")}`;
}

export function verifyOwnerPassphrase(config: OwnerAuthConfig, presented: unknown): boolean {
  if (typeof presented !== "string" || presented.length === 0 || presented.length > 512) return false;
  const digest = scryptSync(presented, config.passSalt, 64, SCRYPT_PARAMS);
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
    v: 1, kind: "owner-session", sid, iat: now, authAt: now, exp: now + OWNER_SESSION_TTL_MS, epoch: config.epoch,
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
    if (typeof parsed.epoch !== "number" || !Number.isInteger(parsed.epoch) || parsed.epoch < 0) return null;
    if (parsed.exp <= now || parsed.iat > now + CLOCK_SKEW_MS || parsed.authAt > now + CLOCK_SKEW_MS) return null;
    if (parsed.exp > parsed.authAt + OWNER_SESSION_ABSOLUTE_MS + CLOCK_SKEW_MS) return null;
    if (parsed.epoch !== config.epoch) return null;
    if (isOwnerSessionRevoked(parsed.sid, now)) return null;
    return parsed as OwnerSessionPayload;
  } catch {
    return null;
  }
}

/**
 * ログアウト失効レジストリ（プロセス内）。
 * sidそのものは保持せずSHA-256ハッシュのみを期限まで保持する（上限10000件）。
 * 制約: サーバーレスの複数インスタンス間では共有されない。全インスタンスで
 * 確実に失効させる手段はepoch引き上げ（ORIGIN_OWNER_SESSION_EPOCH）であり、
 * 必須化（S3/S4）前に共有ストア化を必須条件とする（証拠文書参照）。
 */
const revokedSids = new Map<string, number>();
const MAX_REVOKED = 10_000;
export function ownerSidHash(sid: string): string {
  return createHash("sha256").update(`origin.owner.revoked.v1:${sid}`).digest("hex");
}
export function revokeOwnerSession(payload: OwnerSessionPayload, now: number): boolean {
  for (const [key, exp] of revokedSids) if (exp <= now) revokedSids.delete(key);
  // 期限前の失効情報を容量都合で削除しない（削除するとリプレイが再有効化する）。
  // 満杯なら false を返し、呼び出し側が fail-closed（503）にする。
  if (!revokedSids.has(ownerSidHash(payload.sid)) && revokedSids.size >= MAX_REVOKED) return false;
  revokedSids.set(ownerSidHash(payload.sid), payload.exp);
  return true;
}
export function isOwnerSessionRevoked(sid: string, now: number): boolean {
  const exp = revokedSids.get(ownerSidHash(sid));
  if (exp === undefined) return false;
  if (exp <= now) { revokedSids.delete(ownerSidHash(sid)); return false; }
  return true;
}
/** スライディング更新要否: 残りがTTLの半分未満で、絶対上限内なら更新する。 */
export function shouldRenewOwnerSession(payload: OwnerSessionPayload, now: number): boolean {
  return payload.exp - now < OWNER_SESSION_TTL_MS / 2
    && now < payload.authAt + OWNER_SESSION_ABSOLUTE_MS;
}

/** 重要操作の再認証判定: 初回認証から15分以内のみ「新しい」とみなす。 */
export function isFreshOwnerAuth(
  payload: OwnerSessionPayload,
  now: number,
  maxAgeMs: number = OWNER_REAUTH_MAX_AGE_MS,
): boolean {
  return now - payload.authAt <= maxAgeMs && payload.authAt <= now + CLOCK_SKEW_MS;
}

/**
 * ログイン試行制限の共有ストア用キー（M-04）。
 * 素のSHA-256ではIPアドレスを辞書攻撃で復元できる（IPv4は全数探索可能。
 * DBが漏れれば「いつ・どのIPから試行したか」が平文同然になる）。
 * 署名鍵によるHMAC-SHA256とし、鍵を持たない者にはIP候補との照合も
 * できないようにする。セッション署名・CSRFとはプレフィックスで
 * ドメイン分離する。出力は従来どおりhex64で、ストアのキー形式
 * （CHECK制約）は変えない。鍵ローテーション時は試行窓（60秒）の
 * カウンタが切り替わるが、窓が短く全体上限も同じ鍵で数えるため、
 * リセットは最大で窓1つ分に限られる。
 */
export function ownerLoginAttemptKey(
  config: OwnerAuthConfig,
  kind: "ip" | "global",
  value: string,
): string {
  return createHmac("sha256", config.signing)
    .update(`origin.owner.attempt.v2:${kind}:${value}`)
    .digest("hex");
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

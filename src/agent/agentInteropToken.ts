import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ORIGIN×SOLA interop session tokens (design
 * ORIGIN_SOLA_INTEROP_DESIGN_2026-12-04 §7.2 案1, ruled in §10):
 * short-lived, scope-limited bearer tokens that SOLA receives through
 * the owner-session redirect flow and presents to /api/interop/v1/*.
 *
 * Separation rules (§7.2): the signing secret is its own environment
 * variable (ORIGIN_INTEROP_SECRET), never the runs operator secret and
 * never the approval-capability secret. Tokens are stateless HMAC
 * tokens in the same construction as agentV3Capability (base64url JSON
 * payload + HMAC-SHA256, timing-safe compare) and are never persisted
 * by the server — the client keeps them in memory / sessionStorage
 * only, and the 10-minute TTL bounds the exposure of a leaked token.
 */

export const INTEROP_TOKEN_TTL_MS = 10 * 60 * 1000;
const SECRET_MIN_LENGTH = 32;
const MAX_TOKEN_LENGTH = 2048;

/** Capabilities the interop surface knows about (design §6.0). */
export type InteropCapability =
  | 'agent.run'
  | 'image.generate'
  | 'text.generate'
  | 'search.heavy'
  | 'personal.context';

/** Capabilities implemented by the current slice. Others are refused
 * with CAPABILITY_UNAVAILABLE rather than silently accepted. */
export const INTEROP_IMPLEMENTED_CAPABILITIES: readonly InteropCapability[] = ['agent.run'];

export function isInteropCapability(value: unknown): value is InteropCapability {
  return value === 'agent.run'
    || value === 'image.generate'
    || value === 'text.generate'
    || value === 'search.heavy'
    || value === 'personal.context';
}

/**
 * Owner binding for interop-created runs. Bindings in the runs system
 * are SHA-256 namespace digests, never raw credentials (see the owner
 * binding note in agentOrchestratorV3.ts); the interop namespace is
 * distinct from the operator and browser namespaces so interop runs
 * are never visible under another mode's binding, and vice versa.
 */
export const INTEROP_RUN_OWNER_BINDING = createHash('sha256')
  .update('origin.agent.runs.owner.interop.v1')
  .digest('hex');

type InteropTokenPayload = {
  v: 1;
  kind: 'interop-session';
  scopes: InteropCapability[];
  iat: number;
  exp: number;
};

function secret(env: NodeJS.ProcessEnv): Buffer | null {
  const value = env.ORIGIN_INTEROP_SECRET;
  if (!value || value.length < SECRET_MIN_LENGTH) return null;
  return Buffer.from(value, 'utf8');
}

export function interopConfigured(env: NodeJS.ProcessEnv): boolean {
  return secret(env) !== null;
}

/**
 * Session-issuance opt-in (unauthenticated-chain fix, 2026-12-24).
 *
 * /api/interop/v1/session minted an `agent.run` Bearer for any caller
 * presenting a same-origin Origin header, which a non-browser client
 * can forge — unauthenticated issuance of an execution capability.
 * Until issuance is bound to a real owner session, it is disabled by
 * default and only the exact string 'true' re-enables it (same
 * fail-closed switch style as ORIGIN_AGENT_ATTACHMENTS_ENABLED).
 * Tokens already issued stay verifiable until their 10-minute TTL
 * expires; enabling this switch knowingly restores Origin-header-only
 * issuance and is an explicit risk acceptance, not a fix.
 */
export const ORIGIN_INTEROP_SESSION_ENABLED_ENV = 'ORIGIN_INTEROP_SESSION_ENABLED' as const;

export function interopSessionIssuanceEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[ORIGIN_INTEROP_SESSION_ENABLED_ENV] === 'true';
}

function sign(encodedPayload: string, key: Buffer): string {
  return createHmac('sha256', key).update(encodedPayload).digest('base64url');
}

/**
 * Issues a session token for the given scopes. Throws
 * INTEROP_NOT_CONFIGURED when the secret is not configured, matching
 * the fail-closed posture of the capability issuers.
 */
export function issueInteropToken(
  scopes: readonly InteropCapability[],
  env: NodeJS.ProcessEnv,
  now: number,
): { token: string; expiresAt: number } {
  const key = secret(env);
  if (!key) throw new Error('INTEROP_NOT_CONFIGURED');
  const payload: InteropTokenPayload = {
    v: 1,
    kind: 'interop-session',
    scopes: [...scopes],
    iat: now,
    exp: now + INTEROP_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return { token: `${encoded}.${sign(encoded, key)}`, expiresAt: payload.exp };
}

/**
 * Verifies a presented token. Returns the payload on success, null on
 * any failure (malformed, bad signature, wrong kind, expired) — the
 * caller maps null to the single AUTH_REQUIRED reason code so the
 * failure mode never leaks which check failed.
 */
export function verifyInteropToken(
  token: string | undefined,
  env: NodeJS.ProcessEnv,
  now: number,
): InteropTokenPayload | null {
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;
  const key = secret(env);
  if (!key) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = Buffer.from(sign(encoded, key), 'utf8');
  const presented = Buffer.from(signature, 'utf8');
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<InteropTokenPayload>;
    if (parsed.v !== 1 || parsed.kind !== 'interop-session') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= now) return null;
    if (!Array.isArray(parsed.scopes) || parsed.scopes.some((scope) => !isInteropCapability(scope))) return null;
    return parsed as InteropTokenPayload;
  } catch {
    return null;
  }
}

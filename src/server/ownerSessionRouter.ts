import express, { type Router } from "express";
import { rateLimit } from "express-rate-limit";
import { isSameOriginBrowserRequest } from "../agent/agentOrchestratorV3.js";
import { isAllowedOriginHeader, isFetchMetadataBlocked } from "./originSecurity.js";
import {
  OWNER_SESSION_ABSOLUTE_MS,
  OWNER_SESSION_TTL_MS,
  expiredOwnerSessionCookie,
  isFreshOwnerAuth,
  issueOwnerSession,
  ownerAuthShadowEnabled,
  ownerCsrfToken,
  ownerLoginAttemptKey,
  ownerSidHash,
  readOwnerAuthConfig,
  readOwnerSessionCookie,
  renewOwnerSession,
  revokeOwnerSession,
  serializeOwnerSessionCookie,
  shouldRenewOwnerSession,
  verifyOwnerCsrfToken,
  verifyOwnerPassphrase,
  verifyOwnerSession,
} from "./ownerSessionAuth.js";
import {
  InMemoryOwnerSessionStore,
  createOwnerSessionStoreFromEnv,
  type OwnerSessionSharedStore,
} from "./ownerSessionSharedStore.js";

/**
 * 本物認証 ログインAPI — 影配線スライスS2（既定OFF、必須化しない）。
 * ORIGIN_OWNER_AUTH_ENABLED='true' かつ秘密2件が構成済みのときだけ
 * login/logout/status が働く。それ以外は503で fail-closed。
 * 失効とログイン試行制限は共有ストア（既存Postgres基盤）経由で
 * インスタンス間共有する。認証ON時はPostgres共有ストアが必須で、
 * DB未構成・プロセス内ストアでは503（fail-closed、スイッチ不要）。
 * ストア障害も503。
 * 既存経路の受理条件は一切変えない（必須化はS3/S4の別段階）。
 */

export function createOwnerSessionRouter(
  env: NodeJS.ProcessEnv = process.env,
  injectedStore?: OwnerSessionSharedStore,
): Router {
  const router = express.Router();
  const store: OwnerSessionSharedStore =
    injectedStore ?? createOwnerSessionStoreFromEnv(env) ?? new InMemoryOwnerSessionStore();

  /**
   * 認証ON時はPostgres共有ストア必須＋マイグレーション適用済みが必須。
   * 未適用（テーブル欠如・RLS無効・確認不能）では自動で503にし、
   * 「開示したから有効化してよい」状態を作らない。戻り値trueで応答済み。
   */
  async function sharedStoreGate(res: express.Response): Promise<boolean> {
    if (store.kind !== "postgres") {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_STORE_UNAVAILABLE", authenticated: false });
      return true;
    }
    if (!(await store.verifySchema())) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_SCHEMA_NOT_APPLIED", authenticated: false });
      return true;
    }
    return false;
  }
  /**
   * 共通CORE同等化（PR #1980共通ガード、2026-12-31隔離）: 認証有効化の
   * 入口（login/logout）も chat系と同一判定に揃える。矛盾する
   * Fetch Metadata（cross-site/same-site/none・navigate/no-cors等）と
   * 非直列化Origin（path/userinfo・http降格）は、同Host Origin明示でも
   * 403。APP_URL越境例外は認証入口には適用しない（SameSite=Strict
   * Cookieは越境では成立しないため）。共有ストア照会より前に判定し、未認証の越境要求で
   * DBを叩かせない。既定OFF時の503は従来どおり先に返る。
   */
  function browserGuardOk(req: express.Request): boolean {
    return !isFetchMetadataBlocked(req, { ...env, APP_URL: undefined })
      && isAllowedOriginHeader(req, env)
      && isSameOriginBrowserRequest(req, env);
  }
  function storeUnavailable(res: express.Response): void {
    res.status(503).json({ ok: false, code: "OWNER_AUTH_STORE_UNAVAILABLE", authenticated: false });
  }

  const sessionRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
    },
  });

  router.post("/api/owner/session/login", sessionRateLimitGuard, async (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED" });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED" });
      return;
    }
    if (!browserGuardOk(req)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED" });
      return;
    }
    if (await sharedStoreGate(res)) return;
    const now = Date.now();
    try {
      // IP別5回/分＋全体10回/分を共有ストアで原子的に数える（IP分散対策）。
      // キーは署名鍵HMAC（M-04）。素のハッシュだとDB漏洩時にIPを
      // 辞書攻撃で復元できるため、IP平文も素ハッシュも保存しない。
      const ipAllowed = await store.hitLoginAttempt(ownerLoginAttemptKey(config, "ip", req.ip ?? "unknown"), 5, 60_000, now);
      const globalAllowed = ipAllowed
        ? await store.hitLoginAttempt(ownerLoginAttemptKey(config, "global", "owner-login"), 10, 60_000, now)
        : false;
      if (!ipAllowed || !globalAllowed) {
        res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
        return;
      }
    } catch {
      storeUnavailable(res);
      return;
    }
    const presented = (req.body as { passphrase?: unknown } | undefined)?.passphrase;
    if (!verifyOwnerPassphrase(config, presented)) {
      res.status(401).json({ ok: false, code: "OWNER_AUTH_FAILED" });
      return;
    }
    const { token, payload } = issueOwnerSession(config, now);
    res.setHeader("Set-Cookie", serializeOwnerSessionCookie(token, Math.floor(OWNER_SESSION_TTL_MS / 1000)));
    res.status(200).json({
      ok: true,
      authenticated: true,
      expiresAt: payload.exp,
      absoluteExpiresAt: payload.authAt + OWNER_SESSION_ABSOLUTE_MS,
      csrfToken: ownerCsrfToken(config, payload.sid),
    });
  });

  router.post("/api/owner/session/logout", sessionRateLimitGuard, async (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED" });
      return;
    }
    if (!browserGuardOk(req)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED" });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED" });
      return;
    }
    if (await sharedStoreGate(res)) return;
    const now = Date.now();
    const payload = verifyOwnerSession(config, readOwnerSessionCookie(req.get("cookie")), now);
    if (!payload) {
      res.setHeader("Set-Cookie", expiredOwnerSessionCookie());
      res.status(401).json({ ok: false, code: "OWNER_AUTH_REQUIRED", authenticated: false });
      return;
    }
    // CSRF実検証: sid束縛トークン必須。欠落・不一致では失効もCookie削除もしない。
    if (!verifyOwnerCsrfToken(config, payload.sid, req.get("x-origin-csrf"))) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_CSRF_REQUIRED" });
      return;
    }
    // サーバー側失効（共有ストア＋プロセス内）。同じCookieの再送を拒否する。
    // 記録できなければ成功と言わず503（fail-closed、Cookieも消さない）。
    try {
      await store.revoke(ownerSidHash(payload.sid), payload.exp);
    } catch {
      storeUnavailable(res);
      return;
    }
    if (!revokeOwnerSession(payload, now)) {
      storeUnavailable(res);
      return;
    }
    res.setHeader("Set-Cookie", expiredOwnerSessionCookie());
    res.status(200).json({ ok: true, authenticated: false });
  });

  router.get("/api/owner/session/status", sessionRateLimitGuard, async (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED", authenticated: false });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED", authenticated: false });
      return;
    }
    // status は csrfToken を返す情報面。越境ブラウザ発（img/navigation等）
    // と非直列化Originは遮断する。Origin欠落の非ブラウザは従来どおり。
    if (isFetchMetadataBlocked(req, { ...env, APP_URL: undefined }) || !isAllowedOriginHeader(req, env)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED", authenticated: false });
      return;
    }
    if (await sharedStoreGate(res)) return;
    const now = Date.now();
    const payload = verifyOwnerSession(config, readOwnerSessionCookie(req.get("cookie")), now);
    if (!payload) {
      res.status(200).json({ ok: true, authenticated: false });
      return;
    }
    try {
      if (await store.isRevoked(ownerSidHash(payload.sid), now)) {
        res.status(200).json({ ok: true, authenticated: false });
        return;
      }
    } catch {
      storeUnavailable(res);
      return;
    }
    // スライディング更新を実際に配線する（残りTTL半分未満で再発行、sid/authAt維持）。
    let effective = payload;
    if (shouldRenewOwnerSession(payload, now)) {
      const renewed = renewOwnerSession(config, payload, now);
      if (renewed) {
        effective = renewed.payload;
        res.setHeader("Set-Cookie", serializeOwnerSessionCookie(
          renewed.token, Math.floor((renewed.payload.exp - now) / 1000)));
      }
    }
    res.status(200).json({
      ok: true,
      authenticated: true,
      expiresAt: effective.exp,
      absoluteExpiresAt: payload.authAt + OWNER_SESSION_ABSOLUTE_MS,
      freshAuth: isFreshOwnerAuth(payload, now),
      csrfToken: ownerCsrfToken(config, effective.sid),
    });
  });

  return router;
}

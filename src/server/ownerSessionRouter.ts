import express, { type Router } from "express";
import { rateLimit } from "express-rate-limit";
import { isSameOriginBrowserRequest } from "../agent/agentOrchestratorV3.js";
import {
  OWNER_SESSION_TTL_MS,
  expiredOwnerSessionCookie,
  isFreshOwnerAuth,
  issueOwnerSession,
  ownerAuthShadowEnabled,
  ownerCsrfToken,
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

/**
 * 本物認証 ログインAPI — 影配線スライスS2（既定OFF、必須化しない）。
 * ORIGIN_OWNER_AUTH_ENABLED='true' かつ秘密2件が構成済みのときだけ
 * login/logout/status が働く。それ以外は503で fail-closed。
 * 既存経路の受理条件は一切変えない（必須化はS3/S4の別段階）。
 */

export function createOwnerSessionRouter(env: NodeJS.ProcessEnv = process.env): Router {
  const router = express.Router();
  const loginRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
    },
  });

  // IP分散攻撃対策: インスタンス全体でもログイン試行を上限する（単独利用前提）。
  // 共有ストアでない制約は証拠文書に明記し、必須化前の共有化を必須条件とする。
  const loginGlobalRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: () => "owner-login-global",
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
    },
  });

  router.post("/api/owner/session/login", loginRateLimitGuard, loginGlobalRateLimitGuard, (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED" });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED" });
      return;
    }
    if (!isSameOriginBrowserRequest(req, env)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED" });
      return;
    }
    const now = Date.now();
    const presented = (req.body as { passphrase?: unknown } | undefined)?.passphrase;
    if (!verifyOwnerPassphrase(config, presented)) {
      res.status(401).json({ ok: false, code: "OWNER_AUTH_FAILED" });
      return;
    }
    const { token, payload } = issueOwnerSession(config, now);
    res.setHeader("Set-Cookie", serializeOwnerSessionCookie(token, Math.floor(OWNER_SESSION_TTL_MS / 1000)));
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
      absoluteExpiresAt: payload.authAt + 30 * 24 * 60 * 60 * 1000,
      csrfToken: ownerCsrfToken(config, payload.sid),
    });
  });

  const sessionRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
    },
  });

  router.post("/api/owner/session/logout", sessionRateLimitGuard, (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED" });
      return;
    }
    if (!isSameOriginBrowserRequest(req, env)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED" });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED" });
      return;
    }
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
    // サーバー側失効: 同じCookieの再送（リプレイ）を拒否する。
    revokeOwnerSession(payload, now);
    res.setHeader("Set-Cookie", expiredOwnerSessionCookie());
    res.status(200).json({ ok: true, authenticated: false });
  });

  router.get("/api/owner/session/status", sessionRateLimitGuard, (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED", authenticated: false });
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_NOT_CONFIGURED", authenticated: false });
      return;
    }
    const now = Date.now();
    const payload = verifyOwnerSession(config, readOwnerSessionCookie(req.get("cookie")), now);
    if (!payload) {
      res.status(200).json({ ok: true, authenticated: false });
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
      absoluteExpiresAt: payload.authAt + 30 * 24 * 60 * 60 * 1000,
      freshAuth: isFreshOwnerAuth(payload, now),
      csrfToken: ownerCsrfToken(config, effective.sid),
    });
  });

  return router;
}

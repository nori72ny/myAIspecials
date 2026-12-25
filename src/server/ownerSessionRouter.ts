import express, { type Request, type Router } from "express";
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
  serializeOwnerSessionCookie,
  verifyOwnerPassphrase,
  verifyOwnerSession,
} from "./ownerSessionAuth.js";

/**
 * 本物認証 ログインAPI — 影配線スライスS2（既定OFF、必須化しない）。
 * ORIGIN_OWNER_AUTH_ENABLED='true' かつ秘密2件が構成済みのときだけ
 * login/logout/status が働く。それ以外は503で fail-closed。
 * 既存経路の受理条件は一切変えない（必須化はS3/S4の別段階）。
 */
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_LIMIT = 5;

export function createOwnerSessionRouter(env: NodeJS.ProcessEnv = process.env): Router {
  const router = express.Router();
  const attempts = new Map<string, number[]>();

  function loginRateLimited(req: Request, now: number): boolean {
    const key = req.ip ?? "unknown";
    const recent = (attempts.get(key) ?? []).filter((at) => now - at < LOGIN_WINDOW_MS);
    recent.push(now);
    attempts.set(key, recent);
    if (attempts.size > 10_000) attempts.clear();
    return recent.length > LOGIN_LIMIT;
  }

  router.post("/api/owner/session/login", (req, res) => {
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
    if (loginRateLimited(req, now)) {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED" });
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
      absoluteExpiresAt: payload.authAt + 30 * 24 * 60 * 60 * 1000,
      csrfToken: ownerCsrfToken(config, payload.sid),
    });
  });

  router.post("/api/owner/session/logout", (req, res) => {
    if (!ownerAuthShadowEnabled(env)) {
      res.status(503).json({ ok: false, code: "OWNER_AUTH_DISABLED" });
      return;
    }
    if (!isSameOriginBrowserRequest(req, env)) {
      res.status(403).json({ ok: false, code: "OWNER_AUTH_ORIGIN_REQUIRED" });
      return;
    }
    res.setHeader("Set-Cookie", expiredOwnerSessionCookie());
    res.status(200).json({ ok: true, authenticated: false });
  });

  router.get("/api/owner/session/status", (req, res) => {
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
    res.status(200).json({
      ok: true,
      authenticated: true,
      expiresAt: payload.exp,
      absoluteExpiresAt: payload.authAt + 30 * 24 * 60 * 60 * 1000,
      freshAuth: isFreshOwnerAuth(payload, now),
      csrfToken: ownerCsrfToken(config, payload.sid),
    });
  });

  return router;
}

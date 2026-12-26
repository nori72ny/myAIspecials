import type { NextFunction, Request, RequestHandler, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { isSameOriginBrowserRequest } from "../agent/agentOrchestratorV3.js";
import {
  isFreshOwnerAuth,
  ownerAuthShadowEnabled,
  ownerSidHash,
  readOwnerAuthConfig,
  readOwnerSessionCookie,
  verifyOwnerCsrfToken,
  verifyOwnerSession,
} from "./ownerSessionAuth.js";
import type { OwnerSessionSharedStore } from "./ownerSessionSharedStore.js";

/**
 * 本物認証 S3/S4 影配線: 重要APIの「発行口」への所有者セッション認可。
 *
 * 対象は未認証連鎖の2入口だけに絞る:
 * - POST /api/agent/v3/browser-approval（画面承認capabilityの発行）
 * - POST /api/interop/v1/session（SOLA連携トークンの発行）
 * 発行物はいずれも短命（承認2分・interop 10分）で、消費側
 * （execute/runsのbrowserモード、interop requests）は発行物の検証を
 * 既に持つ。operator資格情報・interop Bearerトークンで認証する経路は
 * Cookie認証ではないため本ゲートの対象にしない（CSRFも適用外）。
 *
 * 既定OFF: ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE が正確な 'true' でない限り
 * 一切介入しない（既存の無効化スイッチによる503はそのまま維持される）。
 * ONのときは fail-closed: 所有者認証が無効・未構成、共有ストアが
 * Postgresでない（複数インスタンス間で失効を共有できない）、ストア障害、
 * 別Origin、未認証・失効済み、CSRF欠落・不一致、再認証15分超過の
 * いずれでも発行口へ到達させない。
 *
 * ONにする前提（未了の間はONにしない）: 実DBマイグレーション適用と
 * 共有ストア実測、クライアントが status 応答の csrfToken を
 * x-origin-csrf ヘッダで送る配線、Previewでの本番同等検査。
 */
export const OWNER_SENSITIVE_PATHS: readonly string[] = [
  "/api/agent/v3/browser-approval",
  "/api/interop/v1/session",
];

/** 必須化スイッチ。正確な 'true' のみ有効（既定OFF）。 */
export function ownerSensitiveGateEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.ORIGIN_OWNER_AUTH_REQUIRE_SENSITIVE === "true";
}

function deny(res: Response, status: number, code: string): void {
  res.status(status).json({ ok: false, code, authenticated: false });
}

export function createOwnerSensitiveGate(
  env: NodeJS.ProcessEnv,
  store: OwnerSessionSharedStore,
  now: () => number = Date.now,
): RequestHandler[] {
  // 認可判定を行う経路にはレート制限を課す（対象外・既定OFFでは数えない）。
  const sensitiveRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method !== "POST"
      || !OWNER_SENSITIVE_PATHS.includes(req.path)
      || !ownerSensitiveGateEnabled(env),
    handler: (_req, res) => {
      res.status(429).json({ ok: false, code: "OWNER_AUTH_RATE_LIMITED", authenticated: false });
    },
  });
  const gate: RequestHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== "POST" || !OWNER_SENSITIVE_PATHS.includes(req.path)) {
      next();
      return;
    }
    if (!ownerSensitiveGateEnabled(env)) {
      // 影配線: 既定OFFでは既存経路の受理条件を一切変えない。
      next();
      return;
    }
    if (!ownerAuthShadowEnabled(env)) {
      deny(res, 503, "OWNER_AUTH_DISABLED");
      return;
    }
    const config = readOwnerAuthConfig(env);
    if (!config) {
      deny(res, 503, "OWNER_AUTH_NOT_CONFIGURED");
      return;
    }
    // 必須化では共有ストア（Postgres）が必須。プロセス内ストアでは
    // ログアウト失効がインスタンス間で共有されず、リプレイを許す。
    if (store.kind !== "postgres") {
      deny(res, 503, "OWNER_AUTH_STORE_UNAVAILABLE");
      return;
    }
    if (!isSameOriginBrowserRequest(req, env)) {
      deny(res, 403, "OWNER_AUTH_ORIGIN_REQUIRED");
      return;
    }
    const at = now();
    const payload = verifyOwnerSession(config, readOwnerSessionCookie(req.get("cookie")), at);
    if (!payload) {
      deny(res, 401, "OWNER_AUTH_REQUIRED");
      return;
    }
    try {
      if (await store.isRevoked(ownerSidHash(payload.sid), at)) {
        deny(res, 401, "OWNER_AUTH_REQUIRED");
        return;
      }
    } catch {
      deny(res, 503, "OWNER_AUTH_STORE_UNAVAILABLE");
      return;
    }
    if (!verifyOwnerCsrfToken(config, payload.sid, req.get("x-origin-csrf"))) {
      deny(res, 403, "OWNER_AUTH_CSRF_REQUIRED");
      return;
    }
    if (!isFreshOwnerAuth(payload, at)) {
      deny(res, 401, "OWNER_AUTH_REAUTH_REQUIRED");
      return;
    }
    next();
    };
  return [sensitiveRateLimitGuard, gate];
}

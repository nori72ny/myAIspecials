import { createHash, randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const CHAT_WINDOW_MS = 60_000;
const CHAT_REQUEST_LIMIT = 60;
const CHAT_BURST_CAPACITY = 8;
const CHAT_CONCURRENCY_LIMIT = 2;
const MAX_RATE_BUCKETS = 10_000;

interface RateBucket {
  tokens: number;
  lastRefillAt: number;
  active: number;
}

/**
 * 失敗応答に載せる要求 ID（外部監査 2026-12-11 第2弾：境界・
 * 404・本文エラーが固定の "UNKNOWN" を返しており、問い合わせ
 * 時に特定できなかった）。形式は従来の jsonError と同じ。
 */
export function createOriginRequestId(): string {
  return `origin-${randomUUID()}`;
}

function jsonError(
  res: Response,
  status: number,
  code: string,
  message: string,
  retryable = false,
  retryAfterSeconds?: number,
) {
  const requestId = createOriginRequestId();
  if (retryAfterSeconds !== undefined) {
    res.setHeader("Retry-After", String(retryAfterSeconds));
  }
  return res.status(status).json({
    code,
    message,
    retryable,
    requestId,
    ...(retryAfterSeconds !== undefined
      ? { retryAfterSeconds, retryAfterMs: retryAfterSeconds * 1_000 }
      : {}),
  });
}

function safeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/**
 * APP_URL例外の実Host境界（外部8.42/10、検証・運用減点の是正）:
 * 設定Originとして例外を認めるのは https（開発用に限り http
 * localhost系）だけ。http の非localhost APP_URL を設定しても
 * 越境例外にはならず、http降格Originは同Host判定でも通らない。
 * 設定ミス時に例外が静かに広がる形を fail closed にする。
 */
function configuredAppOrigin(env: NodeJS.ProcessEnv): string | null {
  if (!env.APP_URL) return null;
  let parsed: URL;
  try {
    parsed = new URL(env.APP_URL);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") return parsed.origin;
  if (parsed.protocol === "http:" && isLocalHostname(parsed.hostname)) return parsed.origin;
  return null;
}

export function applyOriginSecurityHeaders(env: NodeJS.ProcessEnv = process.env) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const isProduction = env.NODE_ENV === "production";
    const scriptSources = isProduction
      ? "'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com"
      : "'self' 'unsafe-inline' 'unsafe-eval'";
    const connectSources = isProduction
      ? "'self' https://cdn.jsdelivr.net https://unpkg.com https://storage.googleapis.com"
      : "'self' ws: wss:";
    const isolatedArtifactRuntime = req.path === "/origin-artifact-sandbox.html";
    const contentSecurityPolicy = isolatedArtifactRuntime
      ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
      : [
          "default-src 'self'",
          `script-src ${scriptSources}`,
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          `connect-src ${connectSources}`,
          "object-src 'none'",
          "base-uri 'self'",
          "frame-ancestors 'none'",
          "form-action 'self'",
          "worker-src 'self' blob:",
        ].join("; ");

    res.setHeader("Content-Security-Policy", contentSecurityPolicy);
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    // The microphone is allowed for this origin only (PR-V3 voice input):
    // `microphone=(self)` lets the app itself use getUserMedia while every
    // cross-origin embed stays denied (frame-ancestors 'none' above also
    // keeps the app from being framed at all). Camera and the rest stay off.
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (isProduction) {
      // Match the platform-served static value (Vercel default) so API
      // responses enforce the same two-year, preload-ready policy instead of
      // a weaker one-year variant (security audit 2026-11-08, P2-3 carry-over).
      res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
    }
    if (req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
    }
    next();
  };
}

/**
 * 共通ガード（2026-12-30、外部8.48/10指摘M-01〜M-04で強化）:
 * Sec-Fetch-Site が付いた変更系要求は、自アプリ発なら same-origin の
 * はずである。cross-site / same-site / none、未知値・重複連結値・
 * 空値は、Origin欠落でも同Host Origin明示（矛盾）でも塞ぐ。
 * 唯一の例外は APP_URL 設定Origin（別Host・httpsのみ、httpは
 * localhost開発経路だけ）からの cross-site / same-site で、
 * 設定済みの越境経路として従来どおり通す。same-origin申告と
 * 別Host Originの併存は矛盾として塞ぐ（外部8.42/10是正）。
 * ヘッダ自体が無い要求（非ブラウザ・サーバー間連携）は従来どおり
 * Origin判定のみに委ねる。判定は完全一致のみ。
 */
export function isFetchMetadataBlocked(
  req: Request,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // N-01（外部8.55/10後）: Siteだけでなく Mode/Dest/User の矛盾も塞ぐ。
  // API fetch は mode=cors|same-origin・dest=empty のみ。navigate
  // （フォーム/直接遷移）・no-cors（img等）・websocket・User付き
  // （ユーザー操作遷移）は、Site欠落・same-origin明示でも不整合。
  // Site欠落＋cors/empty は部分対応ブラウザとして Origin判定へ委ねる。
  const mode = req.get("sec-fetch-mode");
  if (mode !== undefined) {
    const value = mode.trim().toLowerCase();
    if (value !== "cors" && value !== "same-origin") return true;
  }
  const dest = req.get("sec-fetch-dest");
  if (dest !== undefined && dest.trim().toLowerCase() !== "empty") return true;
  if (req.get("sec-fetch-user") !== undefined) return true;
  const raw = req.get("sec-fetch-site");
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (value === "same-origin") {
    // 外部8.42/10是正: same-origin申告なのに Origin が別Host
    // （APP_URL設定Origin含む）なら矛盾。ブラウザは越境なら
    // cross-site/same-site と申告するため、正規経路は壊れない。
    // Origin欠落（GET等）・同Host Originは従来どおり通過。
    const originHeader = req.get("origin");
    if (originHeader === undefined) return false;
    const requestOrigin = safeOrigin(originHeader);
    if (!requestOrigin) return true;
    const parsedOrigin = new URL(requestOrigin);
    let requestHost = (req.get("host") ?? "").toLowerCase();
    // 既定ポート明示のHost（host:443等）はOrigin表記と同一視する。
    if (parsedOrigin.protocol === "https:" && requestHost.endsWith(":443")) requestHost = requestHost.slice(0, -4);
    if (parsedOrigin.protocol === "http:" && requestHost.endsWith(":80")) requestHost = requestHost.slice(0, -3);
    if (parsedOrigin.host.toLowerCase() === requestHost) return false;
    // localhost系の開発経路だけポート差を許容（本番Hostは厳格一致）。
    const requestHostname = requestHost.startsWith("[")
      ? requestHost.slice(0, requestHost.indexOf("]") + 1)
      : requestHost.split(":")[0];
    return !(isLocalHostname(parsedOrigin.hostname) && parsedOrigin.hostname === requestHostname);
  }
  if (value === "cross-site" || value === "same-site") {
    const requestOrigin = safeOrigin(req.get("origin"));
    const configuredOrigin = configuredAppOrigin(env);
    if (
      requestOrigin
      && configuredOrigin
      && requestOrigin === configuredOrigin
      && new URL(requestOrigin).host.toLowerCase() !== (req.get("host") ?? "").toLowerCase()
    ) {
      return false;
    }
  }
  return true;
}

/**
 * N-02（外部8.55/10後）: Originヘッダの厳格判定を共通化する。
 * 欠落は通過（非ブラウザ経路。必須化は呼出側の責務）。明示時は
 * 直列化Origin形式のみ（path/query/fragment/userinfo・空白/制御/
 * カンマ/バックスラッシュ混入は不可。末尾スラッシュ1つだけ許容）、
 * かつ APP_URL設定Origin完全一致か、同Host＋https
 * （httpはlocalhost/127.0.0.1/[::1]の開発経路のみ）。
 */
function parseSerializedOrigin(raw: string): URL | null {
  if (/[\s,\\]/.test(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    || parsed.username || parsed.password || parsed.search || parsed.hash
    || parsed.pathname !== "/"
  ) {
    return null;
  }
  return parsed;
}

export function isAllowedOriginHeader(
  req: Request,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = req.get("origin");
  if (raw === undefined) return true;
  const parsed = parseSerializedOrigin(raw);
  if (!parsed) return false;
  const configuredOrigin = configuredAppOrigin(env);
  if (configuredOrigin && parsed.origin === configuredOrigin) return true;
  const requestHost = req.get("host");
  if (!requestHost || parsed.host.toLowerCase() !== requestHost.toLowerCase()) return false;
  if (parsed.protocol === "https:") return true;
  return isLocalHostname(parsed.hostname);
}

/**
 * 認証入口専用の厳格同Host判定（外部8.42→7.55/10重大2、P0是正）:
 * APP_URL例外を構造的に排除する（envを受け取らず設定Originを一切
 * 参照しない）。login/logout/status・発行口ゲートでは、Fetch
 * Metadata側で例外を外しても Origin判定・同Host判定側に例外が
 * 残ると、ヘッダ無し＋APP_URL Origin明示で越境要求が通ってしまう
 * （SameSite=Strict Cookieは越境では成立せず、正規ブラウザの
 * 認証入口要求は必ず同Host Originになるため例外は不要）。
 * 通過条件は直列化Origin＋同Host（既定ポート明示は同一視）＋https、
 * httpはlocalhost系開発経路のみ（localhost系だけポート差を許容）。
 * Origin欠落は requireOrigin=false の情報面（status）でのみ通過。
 */
export function isStrictSameHostOriginHeader(
  req: Request,
  requireOrigin: boolean,
): boolean {
  const raw = req.get("origin");
  if (raw === undefined) return !requireOrigin;
  const parsed = parseSerializedOrigin(raw);
  if (!parsed) return false;
  const rawHost = req.get("host");
  if (!rawHost || /[\s,\\@/]/.test(rawHost)) return false;
  let requestHost = rawHost.toLowerCase();
  if (parsed.protocol === "https:" && requestHost.endsWith(":443")) requestHost = requestHost.slice(0, -4);
  if (parsed.protocol === "http:" && requestHost.endsWith(":80")) requestHost = requestHost.slice(0, -3);
  if (parsed.host.toLowerCase() === requestHost) {
    if (parsed.protocol === "https:") return true;
    return isLocalHostname(parsed.hostname);
  }
  const requestHostname = requestHost.startsWith("[")
    ? requestHost.slice(0, requestHost.indexOf("]") + 1)
    : requestHost.split(":")[0];
  return isLocalHostname(parsed.hostname) && parsed.hostname === requestHostname;
}

export function requireSafeOriginChatRequest(env: NodeJS.ProcessEnv = process.env) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    // M-03: DELETE等の変更系も対象にする（JSON必須はPOSTのみ。
    // DELETEは本文・Content-Type無しが正規経路のため課さない）。
    // N-04: GET/HEAD/OPTIONSも対象にする。status/runs等のGETは
    // 枠消費・情報面であり、越境ブラウザ発（img/navigation）や
    // 越境Origin明示を通さない。ヘッダ無し非ブラウザと
    // same-origin fetchは従来どおり通過する。
    if (isFetchMetadataBlocked(req, env) || !isAllowedOriginHeader(req, env)) {
      jsonError(res, 403, "CROSS_ORIGIN_REQUEST_BLOCKED", "許可されていない送信元です。");
      return;
    }
    if (method === "POST" && !req.is(["application/json", "application/*+json"])) {
      jsonError(res, 415, "UNSUPPORTED_MEDIA_TYPE", "チャットAPIはJSON形式のリクエストだけを受け付けます。");
      return;
    }
    next();
  };
}

/**
 * 配線第1スライス（セキュリティP0、2026-12-21）: CSRF/Origin検証を
 * POST以外の変更系メソッド（PUT/PATCH/DELETE等）にも広げる単一
 * チョークポイント。既定OFF（ORIGIN_CSRF_ALL_METHODS が 1/true/on の
 * ときだけ有効）で、OFF時は即 next() し既存挙動と完全一致する。
 * ON時もJSON必須は課さない（音声raw本文等を壊さないため）。
 * Origin欠落は単独では通過（非ブラウザ・サーバー間連携を壊さない）が、
 * Sec-Fetch-Site が same-origin 以外ならブラウザ発の不整合として塞ぐ。
 * 判定はすべて完全一致（部分文字列照合なし）。
 */
export function requireSafeOriginCsrfAllMethods(env: NodeJS.ProcessEnv = process.env) {
  const flag = (env.ORIGIN_CSRF_ALL_METHODS ?? "").trim().toLowerCase();
  const enabled = flag === "1" || flag === "true" || flag === "on";
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!enabled) {
      next();
      return;
    }
    const method = req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      next();
      return;
    }
    // N-02: Origin判定は共通の厳格判定へ一本化（欠落は通過）。
    if (isFetchMetadataBlocked(req, env) || !isAllowedOriginHeader(req, env)) {
      jsonError(res, 403, "CROSS_ORIGIN_REQUEST_BLOCKED", "許可されていない送信元です。");
      return;
    }
    next();
  };
}

export function createOriginChatRateLimiter(now: () => number = Date.now, methods: readonly string[] = ["POST"]) {
  const buckets = new Map<string, RateBucket>();
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!methods.includes(req.method)) {
      next();
      return;
    }
    const clientAddress = req.ip || req.socket.remoteAddress || "unknown";
    const key = createHash("sha256").update(clientAddress).digest("hex");
    const currentTime = now();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tokens: CHAT_BURST_CAPACITY, lastRefillAt: currentTime, active: 0 };
      buckets.set(key, bucket);
    }
    const elapsedMs = Math.max(0, currentTime - bucket.lastRefillAt);
    const refill = (elapsedMs / CHAT_WINDOW_MS) * CHAT_REQUEST_LIMIT;
    bucket.tokens = Math.min(CHAT_BURST_CAPACITY, bucket.tokens + refill);
    bucket.lastRefillAt = currentTime;
    if (bucket.tokens < 1) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((1 - bucket.tokens) / CHAT_REQUEST_LIMIT) * CHAT_WINDOW_MS / 1_000),
      );
      jsonError(res, 429, "CHAT_RATE_LIMITED", "短時間の依頼が集中しています。少し待ってから再度お試しください。", true, retryAfterSeconds);
      return;
    }
    if (bucket.active >= CHAT_CONCURRENCY_LIMIT) {
      jsonError(res, 429, "CHAT_CONCURRENCY_LIMITED", "現在ほかの回答を処理中です。完了後に再度お試しください。", true, 2);
      return;
    }
    bucket.tokens -= 1;
    bucket.active += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const activeBucket = buckets.get(key);
      if (activeBucket) activeBucket.active = Math.max(0, activeBucket.active - 1);
    };
    res.once("finish", release);
    res.once("close", release);
    if (buckets.size > MAX_RATE_BUCKETS) {
      const oldestKey = buckets.keys().next().value as string | undefined;
      if (oldestKey && oldestKey !== key) buckets.delete(oldestKey);
    }
    next();
  };
}

// rehearsal6 IPC プロトコル共通部 (隔離)。秘密は含まない。
// チャレンジ応答 (HMAC) で役割を認証し、セッション鍵で各リクエスト/
// レスポンスに MAC を付け、連番でリプレイを拒否する。
// 中指摘修正: 認証成立後のエラー応答にも seq + responseMac 相当の
// errorMac を付け、クライアントは MAC 不一致のエラーを信用しない
// (偽エラーで正常応答を握り潰す・理由をすり替える攻撃を塞ぐ)。
// 認証前のエラー (JSONパース失敗・認証失敗) はセッション鍵がないため
// 署名できず、クライアントは接続を閉じるだけに使う (限界として明記)。
import { createHmac, timingSafeEqual } from "node:crypto";

export function canon(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && Object.getPrototypeOf(v) === Object.prototype)
    return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",")}}`;
  throw new TypeError("non-canonical");
}
export const hmacHex = (key, data) => createHmac("sha256", key).update(data).digest("hex");
export function safeEq(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
export const authMac = (secret, role, serverNonce, clientNonce) =>
  hmacHex(secret, canon(["auth/v6", role, serverNonce, clientNonce]));
export const sessionKeyOf = (secret, role, serverNonce, clientNonce) =>
  hmacHex(secret, canon(["session/v6", role, serverNonce, clientNonce]));
export const authOkMac = (sessionKey, role) =>
  hmacHex(sessionKey, canon(["auth-ok/v6", role]));
export const requestMac = (sessionKey, seq, method, fields) =>
  hmacHex(sessionKey, canon(["request/v6", seq, method, fields]));
export const responseMac = (sessionKey, seq, result) =>
  hmacHex(sessionKey, canon(["response/v6", seq, result]));
export const errorMac = (sessionKey, seq, reasons) =>
  hmacHex(sessionKey, canon(["error/v6", seq, reasons]));
export const ROLE_METHODS = Object.freeze({
  executor: Object.freeze(["submit"]),
  approver: Object.freeze(["inspectPending", "approve"]),
  admin: Object.freeze(["issueIdentityToken", "revokeIdentityToken",
    "inspectRevokedToken",
    "rotateIdentity", "exportPin", "exportLog", "verifyLog",
    "sentDigests", "billingSummary"]),
});
export const MAX_IPC_LINE = 1024 * 1024;

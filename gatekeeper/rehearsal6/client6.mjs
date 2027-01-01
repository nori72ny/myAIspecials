// rehearsal6 門番クライアント (隔離)。重大2: 役割別ファクトリ。
// 実行者クライアントには承認・管理メソッドの参照自体を渡さない
// (executor.approve は undefined)。秘密は自分の役割分だけを保持し、
// 平文では送らない (チャレンジ応答 + セッション鍵MAC + 連番)。
import { connect } from "node:net";
import { randomBytes } from "node:crypto";
import { authMac, sessionKeyOf, authOkMac, requestMac, responseMac, errorMac,
  safeEq, MAX_IPC_LINE } from "./ipc-protocol6.mjs";

async function connectRole(role, { socketPath, secret, timeoutMs = 5000 } = {}) {
  if (!socketPath || typeof secret !== "string" || secret.length < 16)
    throw new TypeError("socketPath-and-role-secret-required");
  const sock = connect(socketPath);
  sock.setEncoding("utf8");
  let buffer = "";
  const waiters = [];
  let closed = false;
  const failAll = (code) => { while (waiters.length) waiters.shift().reject(new Error(code)); };
  sock.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > MAX_IPC_LINE) { failAll("ipc-message-too-large"); sock.destroy(); return; }
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); }
      catch { failAll("ipc-json-parse-failed"); continue; } // 低: 固定エラー理由コード
      const w = waiters.shift();
      if (w) w.resolve(msg);
    }
  });
  sock.on("error", () => failAll("ipc-connection-error"));
  sock.on("close", () => { closed = true; failAll("ipc-connection-closed"); });
  const nextMessage = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ipc-timeout")), timeoutMs);
    waiters.push({ resolve: (m) => { clearTimeout(timer); resolve(m); },
      reject: (e) => { clearTimeout(timer); reject(e); } });
  });
  await new Promise((resolve, reject) => {
    sock.once("connect", resolve);
    sock.once("error", () => reject(new Error("ipc-connection-error")));
  });
  const challenge = await nextMessage();
  if (challenge?.type !== "challenge" || typeof challenge.serverNonce !== "string")
    throw new Error("ipc-challenge-missing");
  const clientNonce = randomBytes(16).toString("hex");
  sock.write(JSON.stringify({ type: "auth", role, clientNonce,
    mac: authMac(secret, role, challenge.serverNonce, clientNonce) }) + "\n");
  const authReply = await nextMessage();
  const sessionKey = sessionKeyOf(secret, role, challenge.serverNonce, clientNonce);
  // auth-ok もセッション鍵MACで検証する (偽サーバーのなりすまし防止)。
  if (authReply?.type !== "auth-ok" || authReply.role !== role
      || !safeEq(authReply.mac, authOkMac(sessionKey, role))) {
    sock.destroy();
    throw new Error(authReply?.reasons?.[0] ?? "ipc-authentication-failed");
  }
  let seq = 0;
  let queue = Promise.resolve();
  const call = (method, fields) => {
    // 連番を守るため直列化する
    const run = async () => {
      if (closed) throw new Error("ipc-connection-closed");
      seq += 1;
      const mySeq = seq;
      sock.write(JSON.stringify({ type: "request", seq: mySeq, method, fields,
        mac: requestMac(sessionKey, mySeq, method, fields) }) + "\n");
      const reply = await nextMessage();
      if (reply?.type === "error") {
        // 中指摘修正: 認証後のエラー応答は seq + errorMac を検証し、
        // 不一致なら理由を信用せず接続を閉じて失敗にする。
        if (reply.seq !== mySeq || !Array.isArray(reply.reasons)
            || !safeEq(reply.mac, errorMac(sessionKey, mySeq, reply.reasons))) {
          sock.destroy();
          throw new Error("ipc-error-mac-invalid");
        }
        // プロトコルエラー後は連番同期が保証できないため接続を閉じる。
        sock.destroy();
        throw new Error(reply.reasons[0] ?? "ipc-error");
      }
      if (reply?.type !== "response" || reply.seq !== mySeq
          || !safeEq(reply.mac, responseMac(sessionKey, mySeq, reply.result))) {
        // M-1修正: response MAC不一致 (偽サーバー/改竄/連番ずれ) では
        // エラー応答時と同様に即座に接続を破棄する。接続を残すと後続の
        // 呼び出しが同一セッション鍵・連番のまま偽応答と混線しうる。
        // 後続呼び出しも即座に失敗させるため closed を同期的に立てる。
        closed = true;
        sock.destroy();
        throw new Error("ipc-response-mac-invalid");
      }
      return reply.result;
    };
    queue = queue.then(run, run);
    return queue;
  };
  const close = () => { try { sock.end(); } catch { /* already closed */ } };
  return { call, close };
}

// 実行者: submit のみ。承認・管理メソッドの参照は存在しない。
export async function createExecutorClient(opts) {
  const { call, close } = await connectRole("executor", opts);
  return Object.freeze({
    submit: (token, operation) => call("submit", { token, operation }),
    close,
  });
}
// 承認者: inspectPending / approve のみ。
export async function createApproverClient(opts) {
  const { call, close } = await connectRole("approver", opts);
  return Object.freeze({
    inspectPending: (token, actionHash) => call("inspectPending", { token, actionHash }),
    approve: (token, actionHash) => call("approve", { token, actionHash }),
    close,
  });
}
// 管理: トークン発行・ピン・ログ照合のみ。submit/approve は持たない。
export async function createAdminClient(opts) {
  const { call, close } = await connectRole("admin", opts);
  return Object.freeze({
    issueIdentityToken: (identityId) => call("issueIdentityToken", { identityId }),
    // M-2: identityId は任意。省略時は門番が issued_tokens と結合して
    // 発行先を特定する (事後監査用)。理由だけ/身分だけの指定も可。
    revokeIdentityToken: (jti, reasonCode, identityId) => {
      const fields = { jti };
      if (reasonCode !== undefined) fields.reasonCode = reasonCode;
      if (identityId !== undefined) fields.identityId = identityId;
      return call("revokeIdentityToken", fields);
    },
    inspectRevokedToken: (jti) => call("inspectRevokedToken", { jti }),
    rotateIdentity: (identityId) => call("rotateIdentity", { identityId }),
    exportPin: () => call("exportPin", {}),
    exportLog: () => call("exportLog", {}),
    verifyLog: (entries, pin) => call("verifyLog", { entries, pin }),
    sentDigests: () => call("sentDigests", {}),
    billingSummary: () => call("billingSummary", {}),
    close,
  });
}

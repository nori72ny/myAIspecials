// rehearsal6 門番プロセス (隔離試作)。重大2: IPC境界の保護。
// - Unix Domain Socket (0600) で待ち受ける。同一ホスト外からは届かない。
// - 能力トークン平文照合は廃止。チャレンジ応答 (HMAC) で役割を認証し、
//   セッション鍵MAC + 連番で改竄・リプレイを拒否する。
// - 役割ごとの秘密・鍵・署名済み許可リストはこのプロセスだけが持つ。
// - OSユーザー分離 (実行者を別ユーザーで走らせソケット/DB/鍵を読めなく
//   する) は配線側の責務で、隔離版では未検証 (PROCESS_SEPARATION6.md)。
// - ネットワーク送信はしない (門番内部スタブ)。費用$0。
// 起動: node gatekeeper-process6.mjs <config.json>
//   config: { socketPath, dbPath, externalPin, requireExternalPin,
//     allowBootstrapEmptyDb, bootstrapRecord, audience,
//     allowlist, allowlistPublicKeyPem, approvalSigningKeyPem,
//     approvalPublicKeyPem, pinSigningKeyPem, pinPublicKeyPem,
//     minAllowlistVersion, identities, thresholds, egressSchema,
//     egressSchemaPublicKeyPem, minEgressSchemaVersion }
//   env: GK_LOG_KEY, GK_IDENTITY_KEY,
//        GK_SECRET_EXECUTOR, GK_SECRET_APPROVER, GK_SECRET_ADMIN
//        (+ ローテーション移行期のみ GK_SECRET_<ROLE>_NEXT を併用可)
import { readFileSync, chmodSync, unlinkSync, existsSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { createGatekeeper } from "./gatekeeper6.mjs";
import { authMac, sessionKeyOf, authOkMac, requestMac, responseMac, errorMac,
  safeEq, ROLE_METHODS, MAX_IPC_LINE } from "./ipc-protocol6.mjs";

const configPath = process.argv[2];
if (!configPath) { console.error("config path required"); process.exit(2); }
const cfg = JSON.parse(readFileSync(configPath, "utf8"));
if (!cfg.socketPath) { console.error("socketPath required"); process.exit(2); }
// 追加: 役割秘密のローテーション。移行期は現行と次期 (GK_SECRET_<ROLE>_NEXT)
// の両方を受け付け、移行完了後は現行を差し替えて旧秘密を外す。
const secrets = {
  executor: [process.env.GK_SECRET_EXECUTOR, process.env.GK_SECRET_EXECUTOR_NEXT],
  approver: [process.env.GK_SECRET_APPROVER, process.env.GK_SECRET_APPROVER_NEXT],
  admin: [process.env.GK_SECRET_ADMIN, process.env.GK_SECRET_ADMIN_NEXT],
};
for (const [role, list] of Object.entries(secrets)) {
  if (typeof list[0] !== "string" || list[0].length < 16) {
    console.error(`role secret required: ${role}`); process.exit(2);
  }
  if (list[1] === "") list[1] = undefined; // 空文字は未設定として扱う
  if (list[1] !== undefined && (typeof list[1] !== "string" || list[1].length < 16)) {
    console.error(`role secret next invalid: ${role}`); process.exit(2);
  }
}
let gate;
try {
  gate = createGatekeeper({
    allowlist: cfg.allowlist,
    allowlistPublicKey: cfg.allowlistPublicKeyPem,
    minAllowlistVersion: cfg.minAllowlistVersion ?? 1,
    identities: cfg.identities ?? [],
    thresholds: cfg.thresholds ?? {},
    egressSchema: cfg.egressSchema ?? null,
    egressSchemaPublicKey: cfg.egressSchemaPublicKeyPem ?? null,
    minEgressSchemaVersion: cfg.minEgressSchemaVersion ?? 1,
    audience: cfg.audience ?? "ORIGIN",
    dbPath: cfg.dbPath ?? null,
    externalPin: cfg.externalPin ?? null,
    requireExternalPin: cfg.requireExternalPin ?? false,
    allowBootstrapEmptyDb: cfg.allowBootstrapEmptyDb ?? false,
    bootstrapRecord: cfg.bootstrapRecord ?? null,
    approvalSigningKey: cfg.approvalSigningKeyPem,
    approvalPublicKey: cfg.approvalPublicKeyPem,
    pinSigningKey: cfg.pinSigningKeyPem ?? null,
    pinPublicKey: cfg.pinPublicKeyPem ?? null,
    logKey: process.env.GK_LOG_KEY,
    identityKey: process.env.GK_IDENTITY_KEY,
  });
} catch (e) {
  // 起動拒否 (外部ピン不整合・連鎖破損等) は固定コードで終了する
  console.error(`startup-refused:${e.message}`);
  process.exit(3);
}
const METHODS = {
  executor: { submit: (f) => gate.executor.submit(f.token, f.operation) },
  approver: {
    inspectPending: (f) => gate.approver.inspectPending(f.token, f.actionHash),
    approve: (f) => gate.approver.approve(f.token, f.actionHash),
  },
  admin: {
    issueIdentityToken: (f) => gate.admin.issueIdentityToken(f.identityId),
    revokeIdentityToken: (f) =>
      gate.admin.revokeIdentityToken(f.jti, f.reasonCode, f.identityId),
    inspectRevokedToken: (f) => gate.admin.inspectRevokedToken(f.jti),
    rotateIdentity: (f) => gate.admin.rotateIdentity(f.identityId),
    exportPin: () => gate.admin.exportPin(),
    exportLog: () => gate.admin.exportLog(),
    verifyLog: (f) => gate.admin.verifyLog(f.entries, f.pin),
    sentDigests: () => gate.admin.sentDigests(),
    billingSummary: () => gate.admin.billingSummary(),
  },
};

if (existsSync(cfg.socketPath)) unlinkSync(cfg.socketPath);
const server = createServer((sock) => {
  sock.setEncoding("utf8");
  const serverNonce = randomBytes(16).toString("hex");
  let role = null, sessionKey = null, lastSeq = 0, anomalies = 0;
  let buffer = "";
  const send = (obj) => { try { sock.write(JSON.stringify(obj) + "\n"); } catch { /* closed */ } };
  // 中指摘修正: 認証成立後のエラーは seq + errorMac つきで返す。
  const sendError = (seq, reasons) => {
    if (sessionKey && Number.isInteger(seq))
      send({ type: "error", seq, ok: false, reasons,
        mac: errorMac(sessionKey, seq, reasons) });
    else send({ type: "error", seq: seq ?? null, ok: false, reasons });
  };
  const anomaly = (code) => {
    anomalies += 1;
    if (anomalies <= 10) { try { gate.admin.noteAnomaly(code); } catch { /* log full */ } }
    if (anomalies > 20) sock.destroy(); // 異常系の洪水でログを埋めさせない
  };
  send({ type: "challenge", serverNonce });
  sock.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > MAX_IPC_LINE) {
      anomaly("ipc-message-too-large");
      sendError(lastSeq + 1, ["ipc-message-too-large"]);
      sock.destroy();
      return;
    }
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); }
      catch {
        // 低: JSONパース失敗は固定理由コードを返し異常系として記録する
        anomaly("ipc-json-parse-failed");
        sendError(lastSeq + 1, ["ipc-json-parse-failed"]);
        continue;
      }
      if (!role) {
        const r = msg?.type === "auth" ? msg.role : null;
        const matched = r && secrets[r] && typeof msg.clientNonce === "string"
          ? secrets[r].filter(Boolean).find((secret) =>
              safeEq(msg.mac, authMac(secret, r, serverNonce, msg.clientNonce)))
          : null;
        if (!matched) {
          anomaly("ipc-authentication-failed");
          send({ type: "error", seq: null, ok: false, reasons: ["ipc-authentication-failed"] });
          sock.destroy();
          return;
        }
        role = r;
        sessionKey = sessionKeyOf(matched, r, serverNonce, msg.clientNonce);
        send({ type: "auth-ok", role, mac: authOkMac(sessionKey, role) });
        continue;
      }
      if (msg?.type !== "request" || !Number.isInteger(msg.seq)
          || typeof msg.method !== "string" || !msg.fields
          || typeof msg.fields !== "object") {
        anomaly("ipc-request-malformed");
        sendError(Number.isInteger(msg?.seq) ? msg.seq : lastSeq + 1,
          ["ipc-request-malformed"]);
        continue;
      }
      if (msg.seq !== lastSeq + 1) {
        anomaly("ipc-sequence-replay-or-gap");
        sendError(msg.seq, ["ipc-sequence-replay-or-gap"]);
        continue;
      }
      if (!safeEq(msg.mac, requestMac(sessionKey, msg.seq, msg.method, msg.fields))) {
        anomaly("ipc-request-mac-invalid");
        sendError(msg.seq, ["ipc-request-mac-invalid"]);
        continue;
      }
      lastSeq = msg.seq;
      if (!ROLE_METHODS[role].includes(msg.method)) {
        const result = { ok: false, status: "rejected", reasons: ["capability-role-mismatch"] };
        send({ type: "response", seq: msg.seq, result,
          mac: responseMac(sessionKey, msg.seq, result) });
        continue;
      }
      let result;
      try { result = METHODS[role][msg.method](msg.fields); }
      catch (e) { result = { ok: false, status: "rejected", reasons: [`gatekeeper-error:${e.message}`] }; }
      send({ type: "response", seq: msg.seq, result,
        mac: responseMac(sessionKey, msg.seq, result) });
    }
  });
  sock.on("error", () => { /* client disconnect */ });
});
server.listen(cfg.socketPath, () => {
  chmodSync(cfg.socketPath, 0o600);
  const mode = (statSync(cfg.socketPath).mode & 0o777).toString(8);
  process.stdout.write(JSON.stringify({ ready: true, socketPath: cfg.socketPath, mode }) + "\n");
});
const shutdown = () => {
  try { unlinkSync(cfg.socketPath); } catch { /* already gone */ }
  try { gate.admin.close(); } catch { /* already closed */ }
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

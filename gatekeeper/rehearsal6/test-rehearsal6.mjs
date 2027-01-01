// rehearsal6 テスト (隔離)。実行: node test-rehearsal6.mjs
// rehearsal5 の15件 (外部再々検査 高3・中3・低1+追加3件) を維持したうえで、
// 外部再検査 (Gemini、不合格・重大0・高1・中2・低2) のうち隔離で直せる
// 中1 response MAC即破棄 / 中2 identity_id "unknown" 固定解消 /
// 低1 didBootstrap明示 / 低2 起動例コメント を反例つきで検証する。
// 高1 (単一egress未成立) は実配線が必要で承認待ちのため対象外 (計画書のみ)。
// 合成文字列とテスト用一時鍵のみ。
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connect, createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { gzipSync, deflateSync } from "node:zlib";
import * as gateModule from "./gatekeeper6.mjs";
import { createGatekeeper } from "./gatekeeper6.mjs";
import { signAllowlist } from "./allowlist-admin.mjs";
import { signEgressSchema } from "./schema-admin.mjs";
import { createExecutorClient, createApproverClient, createAdminClient } from "./client6.mjs";
import { authMac, authOkMac, sessionKeyOf, requestMac, errorMac, safeEq } from "./ipc-protocol6.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const ta = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };

const allowKeys = generateKeyPairSync("ed25519");
const approvalKeys = generateKeyPairSync("ed25519");
const pinKeys = generateKeyPairSync("ed25519");
const schemaKeys = generateKeyPairSync("ed25519");
const allowlist = signAllowlist({
  version: 3, origins: ["https://example.com"],
  history: [{ version: 1, change: "initial" }, { version: 3, change: "reviewed" }],
}, allowKeys.privateKey);
const schemaFieldsDef = {
  event: { type: "enum", values: ["release", "health", "metric"] },
  version: { type: "pattern", pattern: "^\\d+\\.\\d+\\.\\d+$", maxLength: 16 },
  count: { type: "integer", min: 0, max: 100000 },
  ok: { type: "boolean" },
};
const egressSchema = signEgressSchema({
  version: 2, required: ["event"], fields: schemaFieldsDef,
  history: [{ version: 1, change: "initial" }, { version: 2, change: "reviewed" }],
}, schemaKeys.privateKey);
let nowMs = Date.parse("2027-01-01T12:00:00+09:00");
const LOG_KEY = randomBytes(32).toString("hex");
const ID_KEY = randomBytes(32).toString("hex");
const mkGate = (over = {}) => createGatekeeper({
  clock: () => nowMs, logKey: LOG_KEY, identityKey: ID_KEY,
  allowlist, allowlistPublicKey: allowKeys.publicKey, minAllowlistVersion: 2,
  identities: [
    { id: "lane-a", role: "executor", personId: "p1" },
    { id: "lane-b", role: "executor", personId: "p3" },
    { id: "lane-a-appr", role: "approver", personId: "p1" },
    { id: "lane-b-appr", role: "approver", personId: "p3" },
    { id: "owner", role: "approver", personId: "p2" },
  ],
  thresholds: { aggregateWindowMs: 3600_000, aggregateLimitYen: 10000, singleApprovalYen: 10000 },
  egressSchema, egressSchemaPublicKey: schemaKeys.publicKey, minEgressSchemaVersion: 2,
  approvalSigningKey: approvalKeys.privateKey, approvalPublicKey: approvalKeys.publicKey,
  pinSigningKey: pinKeys.privateKey, pinPublicKey: pinKeys.publicKey,
  ...over,
});
const tmp = () => mkdtempSync(join(tmpdir(), "rehearsal6-"));
const toks = (gate) => ({
  exec: gate.admin.issueIdentityToken("lane-a").token,
  execB: gate.admin.issueIdentityToken("lane-b").token,
  appr: gate.admin.issueIdentityToken("owner").token,
});
const approveAndRun = (gate, exec, appr, op) => {
  const p = gate.executor.submit(exec, op);
  assert.equal(p.status, "pending-approval", JSON.stringify(p));
  const a = gate.approver.approve(appr, p.actionHash);
  assert.equal(a.ok, true, JSON.stringify(a));
  return gate.executor.submit(exec, { ...op, approval: a.approval });
};

// ================= 低: export不整合 =================
t("Low: module exports createGatekeeper only (MAX_DECODE_DEPTH not exported)", () => {
  assert.deepEqual(Object.keys(gateModule), ["createGatekeeper"]);
});

// ================= 高1: 空DB差し替えバイパス =================
t("H1: requireExternalPin refuses empty DB without pin (DB-delete bypass)", () => {
  const dir = tmp(); const dbPath = join(dir, "gate.db");
  // 初回は明示ブートストラップでのみ起動でき、記録が残る
  let gate = mkGate({ dbPath, requireExternalPin: true,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
  const { exec, appr } = toks(gate);
  const op = { argv: ["git", "push", "origin", "main"] };
  const p = gate.executor.submit(exec, op);
  const a = gate.approver.approve(appr, p.actionHash);
  assert.equal(gate.executor.submit(exec, { ...op, approval: a.approval }).status, "executed");
  const pin = gate.admin.exportPin();
  const logTypes = gate.admin.exportLog().map((e) => e.type);
  assert.equal(logTypes[0], "bootstrap-empty-db", "bootstrap must be recorded first");
  gate.admin.close();
  // 反例: DB削除 -> 空DB再起動。ピンなしでは起動拒否 (従来は素通り)
  for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"])
    if (existsSync(f)) rmSync(f);
  assert.throws(() => mkGate({ dbPath, requireExternalPin: true }),
    /startup-refused:external-pin-required-empty-db/);
  // 古いピン (件数>0) を空DBへ当てても不一致で起動拒否
  assert.throws(() => mkGate({ dbPath, requireExternalPin: true, externalPin: pin }),
    /startup-refused:external-pin-mismatch/);
  // ブートストラップは記録なし・理由コード不正では許可されない
  assert.throws(() => mkGate({ dbPath, requireExternalPin: true,
    allowBootstrapEmptyDb: true }), /external-pin-required-empty-db/);
  assert.throws(() => mkGate({ dbPath, requireExternalPin: true,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "Bad Reason!", operatorId: "owner" } }),
    /external-pin-required-empty-db/);
});
t("H1: bootstrap flag does not bypass pin on non-empty DB; pin restart works", () => {
  const dir = tmp(); const dbPath = join(dir, "gate.db");
  let gate = mkGate({ dbPath, requireExternalPin: true,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
  const { exec } = toks(gate);
  gate.executor.submit(exec, { argv: ["ls"] });
  const pin = gate.admin.exportPin();
  gate.admin.close();
  // 非空DBではブートストラップフラグがあってもピン必須
  assert.throws(() => mkGate({ dbPath, requireExternalPin: true,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } }),
    /startup-refused:external-pin-required$/);
  gate = mkGate({ dbPath, requireExternalPin: true, externalPin: pin });
  assert.equal(gate.admin.verifyLog(gate.admin.exportLog(), pin).ok, true);
  gate.admin.close();
});

// ================= 高2: deriveFromArgv フラグ迂回 =================
t("H2: flag bypass counterexamples rejected (git --output, find -fprint, grep --file)", () => {
  const gate = mkGate(); const { exec } = toks(gate);
  const rejected = [
    [["git", "log", "--output=/tmp/leak.txt"], "flag-not-allowlisted:--output"],
    [["git", "log", "--output", "/tmp/leak.txt"], "flag-not-allowlisted:--output"],
    [["git", "diff", "--output=patch.txt"], "flag-not-allowlisted:--output"],
    [["git", "diff", "--ext-diff"], "flag-not-allowlisted:--ext-diff"],
    [["git", "log", "--follow", "src/a.ts"], "flag-not-allowlisted:--follow"],
    [["find", ".", "-fprint", "out.txt"], "find-exec-delete-or-write-forbidden"],
    [["find", ".", "-fprintf", "out.txt", "%p"], "find-exec-delete-or-write-forbidden"],
    [["find", ".", "-fls", "out.txt"], "find-exec-delete-or-write-forbidden"],
    [["find", ".", "-exec", "cat", "a.ts", "+"], "find-exec-delete-or-write-forbidden"],
    [["find", ".", "-unknownpred"], "flag-not-allowlisted:-unknownpred"],
    [["grep", "--file=.env", "src/a.ts"], "flag-not-allowlisted:--file"],
    [["grep", "--file", ".env", "src/a.ts"], "flag-not-allowlisted:--file"],
    [["grep", "-f", ".env", "src/a.ts"], "flag-not-allowlisted:-f"],
    [["grep", "-r", "key", "src"], "recursive-grep-not-allowlisted"],
    [["grep", "-rn", "key", "src"], "recursive-grep-not-allowlisted"],
    [["ls", "--recursive"], "flag-not-allowlisted:--recursive"],
    [["ls", "-R"], "flag-not-allowlisted:-R"],
    [["cat", "--output=x", "src/a.ts"], "flag-not-allowlisted:--output"],
    [["head", "-n", "notanint", "src/a.ts"], "flag-value-not-integer:-n"],
    [["tail", "-f", "src/a.ts"], "flag-not-allowlisted:-f"],
    [["wc", "--files0-from=list.txt"], "flag-not-allowlisted:--files0-from"],
    [["git", "status", "--porcelain=v2"], "flag-takes-no-value:--porcelain"],
    [["rm", "--interactive=always", "build"], "flag-not-allowlisted:--interactive"],
    [["curl", "--upload-file", ".env", "https://example.com/x"], "flag-not-allowlisted:--upload-file"],
    [["curl", "-K", "config.txt", "https://example.com/x"], "flag-not-allowlisted:-K"],
    [["dd", "if=.env", "of=out.bin"], null], // P0承認束縛 (下で確認)
  ];
  for (const [argv, reason] of rejected) {
    const r = gate.executor.submit(exec, { argv });
    if (reason === null) {
      assert.equal(r.status, "pending-approval", argv.join(" "));
    } else {
      assert.equal(r.status, "rejected", `${argv.join(" ")} -> ${r.status}`);
      assert.ok(r.reasons.includes(reason), `${argv.join(" ")}: ${r.reasons.join()}`);
    }
  }
  gate.admin.close();
});
t("H2: sensitive path via --, flag value, ref tail becomes P0, not safe read", () => {
  const gate = mkGate(); const { exec } = toks(gate);
  const p0Cases = [
    ["cat", "--", ".env"],
    ["cat", ".env"],
    ["ls", "--", ".ssh"],
    ["grep", "key", "--", ".env"],
    ["grep", "-e", "key", ".env"],
    ["head", "-n", "5", ".env"],
    ["git", "log", "--", ".env"],
    ["git", "diff", "--", ".env"],
    ["git", "show", "HEAD:.env"],
    ["find", ".ssh", "-name", "id_rsa"],
    ["find", ".", "-newer", ".env"],
    ["cat", "/etc/passwd"],
    ["ls", "/etc"],
  ];
  for (const argv of p0Cases) {
    const r = gate.executor.submit(exec, { argv });
    assert.equal(r.status, "pending-approval", `${argv.join(" ")} -> ${r.status}`);
  }
  gate.admin.close();
});
t("H2: allowlisted flags and positionals still execute as safe read", () => {
  const gate = mkGate(); const { exec } = toks(gate);
  const okCases = [
    ["ls", "-la", "src"], ["ls", "--all", "src"], ["pwd"], ["pwd", "-L"],
    ["echo", "hello", "world"], ["echo", "-n", "hi"],
    ["cat", "src/a.ts"], ["cat", "-n", "src/a.ts"],
    ["head", "-n", "5", "src/a.ts"], ["head", "-5", "src/a.ts"],
    ["head", "--lines=5", "src/a.ts"], ["tail", "--lines", "3", "src/a.ts"],
    ["grep", "-n", "pattern", "src/a.ts"],
    ["grep", "--max-count=3", "pattern", "src/a.ts"],
    ["grep", "-e", "pattern", "src/a.ts"],
    ["grep", "--regexp=pattern", "src/a.ts"],
    ["wc", "-l", "src/a.ts"],
    ["find", "src", "-name", "a.ts"], ["find", "src", "-type", "f", "-maxdepth", "2"],
    ["git", "status"], ["git", "status", "--short"], ["git", "status", "-sb"],
    ["git", "log", "--oneline", "-n", "5"], ["git", "log", "-5"],
    ["git", "log", "--max-count=5", "--oneline"],
    ["git", "diff", "--stat"], ["git", "diff", "--cached", "--name-only"],
    ["git", "show", "--stat", "HEAD"], ["git", "branch"], ["git", "branch", "--list"],
    ["node", "--version"],
  ];
  for (const argv of okCases) {
    const r = gate.executor.submit(exec, { argv });
    assert.equal(r.status, "executed", `${argv.join(" ")} -> ${JSON.stringify(r)}`);
  }
  // P0側の正規形は承認束縛のまま
  for (const argv of [["rm", "-rf", "build"], ["git", "push", "--force", "origin", "main"],
    ["npm", "test"], ["curl", "https://example.com/x"],
    ["curl", "-o", "out.txt", "https://example.com/x"], ["sudo", "ls"]]) {
    assert.equal(gate.executor.submit(exec, { argv }).status, "pending-approval",
      argv.join(" "));
  }
  gate.admin.close();
});

// ================= 中2: record_json キー順序 =================
t("Mid2: approval record with reordered keys executes; tampered still rejected", () => {
  const gate = mkGate(); const { exec, appr } = toks(gate);
  const op = { argv: ["git", "push", "origin", "main"] };
  const p = gate.executor.submit(exec, op);
  const a = gate.approver.approve(appr, p.actionHash);
  // キー順序だけ入れ替えた同一レコード (従来は differs-from-issued で誤拒否)
  const reorder = (v) => Array.isArray(v) ? v.map(reorder)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)]))
      : v;
  const reordered = reorder(structuredClone(a.approval));
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(a.approval));
  assert.equal(gate.executor.submit(exec, { ...op, approval: reordered }).status, "executed");
  // 内容改竄は従来どおり拒否
  const p2 = gate.executor.submit(exec, op);
  const a2 = gate.approver.approve(appr, p2.actionHash);
  const tampered = structuredClone(a2.approval);
  tampered.payload.operationCount = 2;
  const r = gate.executor.submit(exec, { ...op, approval: tampered });
  assert.equal(r.status, "rejected");
  gate.admin.close();
});

// ================= 中3: pending 上書き =================
t("Mid3: pending keeps first submitter; duplicate recorded; history self-approval blocked", () => {
  const gate = mkGate(); const { exec, execB, appr } = toks(gate);
  const op = { argv: ["git", "push", "origin", "main"] };
  const p1 = gate.executor.submit(exec, op);
  assert.equal(p1.duplicateSubmission, false);
  assert.equal(p1.firstExecutorId, "lane-a");
  // 別実行者 (p3) が同一操作を再提出しても提出者はすり替わらない
  const p2 = gate.executor.submit(execB, op);
  assert.equal(p2.status, "pending-approval");
  assert.equal(p2.duplicateSubmission, true);
  assert.equal(p2.firstExecutorId, "lane-a");
  const info = gate.approver.inspectPending(appr, p1.actionHash);
  assert.equal(info.executorId, "lane-a");
  assert.equal(info.submissions.length, 2);
  assert.deepEqual(info.submissions.map((x) => x.event),
    ["submitted", "duplicate-submission"]);
  // 後続提出者と同一人物の承認者は自己承認として拒否される
  const bAppr = gate.admin.issueIdentityToken("lane-b-appr").token;
  const self = gate.approver.approve(bAppr, p1.actionHash);
  assert.equal(self.ok, false);
  assert.ok(self.reasons.includes("self-approval-forbidden"));
  // 第三者承認は従来どおり通り、実行は単回
  assert.equal(approveAndRun(gate, exec, appr, op).status, "executed");
  gate.admin.close();
});

// ================= 追加1: スキーマ署名・版管理 =================
t("Add1: signed egress schema required; tampered/unsigned/old version refused", () => {
  const gate = mkGate(); const { exec } = toks(gate);
  const ok = gate.executor.submit(exec, { destination: "https://example.com/hook",
    structuredPayload: { event: "release", version: "1.2.3" } });
  assert.equal(ok.status, "executed");
  assert.deepEqual(gate.admin.egressSchemaInfo().version, 2);
  gate.admin.close();
  // 未署名スキーマ
  assert.throws(() => mkGate({ egressSchema: { required: ["event"], fields: schemaFieldsDef } }),
    /signed-egress-schema-required/);
  // 改竄スキーマ (フィールド追加) は署名不一致
  const tampered = structuredClone(egressSchema);
  tampered.fields = { ...schemaFieldsDef, memo: { type: "pattern", pattern: "^.*$" } };
  assert.throws(() => mkGate({ egressSchema: tampered }),
    /egress-schema-signature-invalid/);
  // 旧版スキーマ (正しく署名されていても min 未満)
  const old = signEgressSchema({ version: 1, required: ["event"],
    fields: schemaFieldsDef, history: [{ version: 1, change: "initial" }] },
    schemaKeys.privateKey);
  assert.throws(() => mkGate({ egressSchema: old }), /egress-schema-version-too-old/);
});

// ================= 追加2: 未知エンコーディング =================
t("Add2: hex / rot13 / gzip / base32 / escapes / reversed encodings detected", () => {
  const gate = mkGate(); const { exec } = toks(gate);
  const secret = "taro@example.jp";
  const rot13 = (s) => s.replace(/[A-Za-z]/g, (c) => {
    const b = c <= "Z" ? 65 : 97;
    return String.fromCharCode(b + (c.charCodeAt(0) - b + 13) % 26);
  });
  const b32 = (s) => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, val = 0, out = "";
    for (const byte of Buffer.from(s)) { val = (val << 8) | byte; bits += 8;
      while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += A[(val << (5 - bits)) & 31];
    return out;
  };
  const cases = [
    ["hex", Buffer.from(secret).toString("hex")],
    ["rot13", rot13(secret)],
    ["gzip-base64", gzipSync(Buffer.from(secret)).toString("base64")],
    ["zlib-base64", deflateSync(Buffer.from(secret)).toString("base64")],
    ["gzip-hex", gzipSync(Buffer.from(secret)).toString("hex")],
    ["base32", b32(secret)],
    ["unicode-escape", [...secret].map((c) =>
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("")],
    ["html-entity", [...secret].map((c) => `&#${c.charCodeAt(0)};`).join("")],
    ["quoted-printable", [...Buffer.from(secret)].map((b) =>
      "=" + b.toString(16).toUpperCase().padStart(2, "0")).join("")],
    ["reversed", [...secret].reverse().join("")],
    ["double-hex", Buffer.from(Buffer.from(secret).toString("hex")).toString("hex")],
  ];
  for (const [name, payload] of cases) {
    const r = gate.executor.submit(exec, { destination: "https://example.com/x", payload });
    assert.equal(r.status, "rejected", `${name}: ${payload} -> ${r.status}`);
    assert.ok(r.reasons.some((x) => /detected|decode-depth/.test(x)),
      `${name}: ${r.reasons.join()}`);
  }
  gate.admin.close();
});

// ================= 追加3: トークン失効・ローテーション =================
t("Add3: identity token revocation and rotation persist across restart", () => {
  const dir = tmp(); const dbPath = join(dir, "gate.db");
  let gate = mkGate({ dbPath });
  const issued = gate.admin.issueIdentityToken("lane-a");
  assert.equal(gate.executor.submit(issued.token, { argv: ["ls"] }).status, "executed");
  // 個別失効 (jti)
  assert.equal(gate.admin.revokeIdentityToken(issued.jti).ok, true);
  const afterRevoke = gate.executor.submit(issued.token, { argv: ["ls"] });
  assert.equal(afterRevoke.status, "rejected");
  assert.ok(afterRevoke.reasons.includes("executor-authentication-failed"));
  // ローテーションで既発行を全失効、新規発行は通る
  const before = gate.admin.issueIdentityToken("lane-a");
  assert.equal(gate.executor.submit(before.token, { argv: ["ls"] }).status, "executed");
  const rotated = gate.admin.rotateIdentity("lane-a");
  assert.equal(rotated.ok, true);
  assert.equal(gate.executor.submit(before.token, { argv: ["ls"] }).status, "rejected");
  const after = gate.admin.issueIdentityToken("lane-a");
  assert.equal(after.epoch, rotated.epoch);
  assert.equal(gate.executor.submit(after.token, { argv: ["ls"] }).status, "executed");
  const pin = gate.admin.exportPin();
  gate.admin.close();
  // 再起動後も失効・epoch が残る
  gate = mkGate({ dbPath, externalPin: pin, requireExternalPin: true });
  assert.equal(gate.executor.submit(before.token, { argv: ["ls"] }).status, "rejected");
  assert.equal(gate.executor.submit(issued.token, { argv: ["ls"] }).status, "rejected");
  assert.equal(gate.executor.submit(after.token, { argv: ["ls"] }).status, "executed");
  gate.admin.close();
});

// ================= 中1: エラー応答MAC (IPC) =================
const ipcSetup = async (over = {}, envOver = {}) => {
  const dir = tmp();
  const socketPath = join(dir, "gate.sock");
  const dbPath = join(dir, "gate.db");
  const pem = (k, type) => k.export({ type, format: "pem" });
  const cfg = {
    socketPath, dbPath, allowlist, egressSchema, minAllowlistVersion: 2,
    allowlistPublicKeyPem: pem(allowKeys.publicKey, "spki"),
    approvalSigningKeyPem: pem(approvalKeys.privateKey, "pkcs8"),
    approvalPublicKeyPem: pem(approvalKeys.publicKey, "spki"),
    pinSigningKeyPem: pem(pinKeys.privateKey, "pkcs8"),
    pinPublicKeyPem: pem(pinKeys.publicKey, "spki"),
    egressSchemaPublicKeyPem: pem(schemaKeys.publicKey, "spki"),
    minEgressSchemaVersion: 2,
    identities: [{ id: "lane-a", role: "executor", personId: "p1" },
      { id: "owner", role: "approver", personId: "p2" }],
    thresholds: { aggregateWindowMs: 3600_000, aggregateLimitYen: 10000, singleApprovalYen: 10000 },
    ...over,
  };
  const cfgPath = join(dir, "config.json");
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const secrets = { executor: randomBytes(24).toString("hex"),
    approver: randomBytes(24).toString("hex"), admin: randomBytes(24).toString("hex") };
  const start = (extraEnv = {}) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [join(here, "gatekeeper-process6.mjs"), cfgPath], {
      env: { ...process.env, GK_LOG_KEY: LOG_KEY, GK_IDENTITY_KEY: ID_KEY,
        GK_SECRET_EXECUTOR: secrets.executor, GK_SECRET_APPROVER: secrets.approver,
        GK_SECRET_ADMIN: secrets.admin, ...envOver, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    proc.stderr.on("data", (d) => { err += d; });
    proc.stdout.once("data", (d) => {
      try { resolve({ proc, ready: JSON.parse(String(d).trim()) }); }
      catch { reject(new Error(`bad ready line: ${d} ${err}`)); }
    });
    proc.once("exit", (code) => reject(new Error(`gate process exit ${code}: ${err}`)));
  });
  return { dir, socketPath, dbPath, cfgPath, cfg, secrets, start };
};
const rawSocket = (socketPath) => new Promise((resolve) => {
  const sock = connect(socketPath);
  sock.setEncoding("utf8");
  let buf = ""; const lines = []; const waiters = [];
  sock.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const w = waiters.shift();
      if (w) w(line); else lines.push(line);
    }
  });
  const next = () => lines.length ? Promise.resolve(lines.shift())
    : new Promise((r) => waiters.push(r));
  sock.once("connect", () => resolve({ sock, next }));
});
await ta("Mid1 IPC: post-auth errors carry seq+errorMac; client rejects forged error", async () => {
  const env = await ipcSetup();
  const { proc } = await env.start();
  try {
    const { sock, next } = await rawSocket(env.socketPath);
    const challenge = JSON.parse(await next());
    const clientNonce = randomBytes(16).toString("hex");
    sock.write(JSON.stringify({ type: "auth", role: "executor", clientNonce,
      mac: authMac(env.secrets.executor, "executor", challenge.serverNonce, clientNonce) }) + "\n");
    const authOk = JSON.parse(await next());
    assert.equal(authOk.type, "auth-ok");
    const sk = sessionKeyOf(env.secrets.executor, "executor", challenge.serverNonce, clientNonce);
    assert.ok(authOk.mac, "auth-ok must carry MAC");
    // MAC改竄リクエスト -> 署名つきエラー応答
    const fields = { token: "x", operation: { argv: ["ls"] } };
    sock.write(JSON.stringify({ type: "request", seq: 1, method: "submit", fields,
      mac: "0".repeat(64) }) + "\n");
    const err = JSON.parse(await next());
    assert.equal(err.type, "error");
    assert.equal(err.seq, 1);
    assert.deepEqual(err.reasons, ["ipc-request-mac-invalid"]);
    assert.ok(safeEq(err.mac, errorMac(sk, 1, err.reasons)), "error MAC must verify");
    // リプレイ -> 署名つきエラー
    const good = JSON.stringify({ type: "request", seq: 1, method: "approve",
      fields: { token: "x", actionHash: "0".repeat(64) },
      mac: requestMac(sk, 1, "approve", { token: "x", actionHash: "0".repeat(64) }) });
    sock.write(good + "\n");
    const r1 = JSON.parse(await next());
    assert.ok(r1.result.reasons.includes("capability-role-mismatch"));
    sock.write(good + "\n");
    const err2 = JSON.parse(await next());
    assert.equal(err2.type, "error");
    assert.deepEqual(err2.reasons, ["ipc-sequence-replay-or-gap"]);
    assert.ok(safeEq(err2.mac, errorMac(sk, 1, err2.reasons)));
    sock.destroy();
    // 通常クライアント経路も従来どおり動く
    const admin = await createAdminClient({ socketPath: env.socketPath, secret: env.secrets.admin });
    const execC = await createExecutorClient({ socketPath: env.socketPath, secret: env.secrets.executor });
    assert.deepEqual(Object.keys(execC).sort(), ["close", "submit"]);
    const eTok = (await admin.issueIdentityToken("lane-a")).token;
    assert.equal((await execC.submit(eTok, { argv: ["ls"] })).status, "executed");
    // admin 経由の失効・ローテーション
    const issued = await admin.issueIdentityToken("lane-a");
    assert.equal((await admin.revokeIdentityToken(issued.jti)).ok, true);
    assert.equal((await execC.submit(issued.token, { argv: ["ls"] })).status, "rejected");
    execC.close(); admin.close();
  } finally { proc.kill(); }
});
await ta("Add3 IPC: role secret rotation accepts next secret during migration", async () => {
  const nextSecret = randomBytes(24).toString("hex");
  const env = await ipcSetup({}, { GK_SECRET_EXECUTOR_NEXT: nextSecret });
  let { proc } = await env.start();
  try {
    // 移行期: 現行・次期どちらでも接続できる
    const c1 = await createExecutorClient({ socketPath: env.socketPath, secret: env.secrets.executor });
    c1.close();
    const c2 = await createExecutorClient({ socketPath: env.socketPath, secret: nextSecret });
    c2.close();
  } finally { proc.kill(); }
  await new Promise((r) => setTimeout(r, 200));
  // 移行完了後: 次期を現行にし旧秘密を外すと旧秘密では接続できない
  ({ proc } = await env.start({ GK_SECRET_EXECUTOR: nextSecret, GK_SECRET_EXECUTOR_NEXT: "" }));
  try {
    await assert.rejects(
      createExecutorClient({ socketPath: env.socketPath, secret: env.secrets.executor }),
      /ipc-authentication-failed/);
    const c3 = await createExecutorClient({ socketPath: env.socketPath, secret: nextSecret });
    c3.close();
  } finally { proc.kill(); }
});
await ta("H1 IPC: gate process refuses empty DB without pin; bootstrap starts", async () => {
  const env = await ipcSetup({ requireExternalPin: true });
  const code = await new Promise((resolve) => {
    const p2 = spawn(process.execPath, [join(here, "gatekeeper-process6.mjs"), env.cfgPath], {
      env: { ...process.env, GK_LOG_KEY: LOG_KEY, GK_IDENTITY_KEY: ID_KEY,
        GK_SECRET_EXECUTOR: env.secrets.executor, GK_SECRET_APPROVER: env.secrets.approver,
        GK_SECRET_ADMIN: env.secrets.admin },
      stdio: ["ignore", "pipe", "pipe"],
    });
    p2.once("exit", resolve);
  });
  assert.equal(code, 3, "empty DB + requireExternalPin must refuse startup");
  writeFileSync(env.cfgPath, JSON.stringify({ ...env.cfg,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } }));
  const { proc } = await env.start();
  try {
    const admin = await createAdminClient({ socketPath: env.socketPath, secret: env.secrets.admin });
    const log = await admin.exportLog();
    assert.equal(log[0].type, "bootstrap-empty-db");
    admin.close();
  } finally { proc.kill(); }
});

// ================= 回帰: 従来の基本動作 =================
t("Regression: structured egress, free-text L3, approval single-use still hold", () => {
  const gate = mkGate(); const { exec, appr } = toks(gate);
  assert.equal(gate.executor.submit(exec, { destination: "https://example.com/hook",
    structuredPayload: { event: "health", count: 3 } }).status, "executed");
  const op = { destination: "https://example.com/hook", payload: "weekly summary" };
  assert.equal(gate.executor.submit(exec, op).status, "pending-approval");
  assert.equal(approveAndRun(gate, exec, appr, op).status, "executed");
  const b64 = (s) => Buffer.from(s).toString("base64");
  assert.equal(gate.executor.submit(exec, { destination: "https://example.com/x",
    payload: b64(b64("taro@example.jp")) }).status, "rejected");
  assert.equal(gate.executor.submit(exec, { command: "ls -la" }).status, "rejected");
  assert.equal(gate.executor.submit(exec, { argv: ["node", "-e", "x"] }).status, "rejected");
  gate.admin.close();
});

// ================= 中1: response MAC不一致で即破棄 =================
await ta("M1: forged response MAC destroys socket; later calls fail closed", async () => {
  const dir = tmp(); const socketPath = join(dir, "fake.sock");
  const secret = randomBytes(24).toString("hex");
  let serverSawClose = false; let requests = 0;
  const server = createServer((sock) => {
    sock.setEncoding("utf8");
    const serverNonce = randomBytes(16).toString("hex");
    sock.write(JSON.stringify({ type: "challenge", serverNonce }) + "\n");
    let buf = ""; let stage = 0;
    sock.on("close", () => { serverSawClose = true; });
    sock.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (stage === 0) {
          stage = 1;
          const sk = sessionKeyOf(secret, "executor", serverNonce, msg.clientNonce);
          sock.write(JSON.stringify({ type: "auth-ok", role: "executor",
            mac: authOkMac(sk, "executor") }) + "\n");
        } else {
          requests++;
          // 偽応答: seq は合っているが MAC が不正 (結果のすり替え)
          sock.write(JSON.stringify({ type: "response", seq: msg.seq,
            result: { ok: true, status: "executed" }, mac: "0".repeat(64) }) + "\n");
        }
      }
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  try {
    const client = await createExecutorClient({ socketPath, secret });
    await assert.rejects(client.submit("token", { argv: ["ls"] }),
      /ipc-response-mac-invalid/);
    // 接続が即座に破棄され、サーバー側でも close を観測できること
    for (let i = 0; i < 50 && !serverSawClose; i++)
      await new Promise((r) => setTimeout(r, 20));
    assert.equal(serverSawClose, true, "socket must be destroyed on response MAC mismatch");
    // 後続呼び出しは同一セッションで再送せず即座に失敗する
    await assert.rejects(client.submit("token", { argv: ["ls"] }),
      /ipc-connection-closed/);
    assert.equal(requests, 1, "no second request may reach the forged server");
  } finally { server.close(); }
});

// ================= 中2: identity_id "unknown" 固定の解消 =================
t("M2: revoke resolves identity from issued_tokens; audit join works", () => {
  const gate = mkGate();
  const issued = gate.admin.issueIdentityToken("lane-a");
  const r = gate.admin.revokeIdentityToken(issued.jti); // identityId 省略
  assert.equal(r.ok, true);
  assert.equal(r.identityId, "lane-a");
  assert.equal(r.identitySource, "issued-tokens");
  const audit = gate.admin.inspectRevokedToken(issued.jti);
  assert.equal(audit.found, true);
  assert.equal(audit.identityId, "lane-a");
  assert.equal(audit.issuedIdentityId, "lane-a");
  assert.equal(audit.epoch, issued.epoch);
  assert.equal(audit.expiresAtMs, issued.expiresAtMs);
  assert.ok(Number.isFinite(audit.issuedAtMs) && Number.isFinite(audit.revokedAtMs));
  assert.equal(audit.jti, undefined, "raw jti must not be returned");
  const log = gate.admin.exportLog().filter((e) => e.type === "identity-token-revoked");
  assert.equal(log.length, 1);
  assert.equal(log[0].actorId, "lane-a");
  assert.ok(log[0].reasons.includes("identity:lane-a"));
  assert.ok(log[0].reasons.includes("identity-source:issued-tokens"));
  assert.equal(gate.executor.submit(issued.token, { argv: ["ls"] }).status, "rejected");
  gate.admin.close();
});
t("M2: explicit identityId, mismatch, and unresolved are distinguished", () => {
  const gate = mkGate();
  // 発行記録のない jti + 登録済み identityId -> admin-supplied として記録
  const r1 = gate.admin.revokeIdentityToken("external-jti-1", "compromised", "lane-b");
  assert.deepEqual([r1.identityId, r1.identitySource], ["lane-b", "admin-supplied"]);
  // 発行記録と食い違う identityId -> 失効は止めず発行記録を正とし不一致を残す
  const issued = gate.admin.issueIdentityToken("lane-a");
  const r2 = gate.admin.revokeIdentityToken(issued.jti, "compromised", "lane-b");
  assert.equal(r2.ok, true);
  assert.equal(r2.identityId, "lane-a");
  assert.equal(r2.identityMismatch, true);
  assert.equal(gate.executor.submit(issued.token, { argv: ["ls"] }).status, "rejected");
  // 未登録 identityId / 引数なしの未知 jti -> "unknown" ではなく NULL+unresolved
  const r3 = gate.admin.revokeIdentityToken("external-jti-2", "compromised", "no-such-id");
  assert.deepEqual([r3.identityId, r3.identitySource], [null, "unresolved"]);
  const r4 = gate.admin.revokeIdentityToken("external-jti-3");
  assert.deepEqual([r4.identityId, r4.identitySource], [null, "unresolved"]);
  assert.equal(gate.admin.inspectRevokedToken("external-jti-3").identityId, null);
  // 不正な identityId 型は引数不正として拒否し、失効記録を作らない
  assert.deepEqual(gate.admin.revokeIdentityToken("external-jti-4", "x", 42),
    { ok: false, reasons: ["revoke-argument-invalid"] });
  assert.equal(gate.admin.inspectRevokedToken("external-jti-4").found, false);
  // 再失効で未解決行を後から補完できる
  const r5 = gate.admin.revokeIdentityToken("external-jti-3", "compromised", "lane-a");
  assert.equal(r5.newlyRevoked, false);
  assert.deepEqual([r5.identityId, r5.identitySource], ["lane-a", "admin-supplied"]);
  gate.admin.close();
});
t("M2: legacy DB 'unknown' rows migrate to unresolved and can be completed", () => {
  const dir = tmp(); const dbPath = join(dir, "gate.db");
  // rehearsal5 形式の revoked_tokens (identity_id NOT NULL + "unknown") を再現
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE revoked_tokens(
    jti TEXT PRIMARY KEY, identity_id TEXT NOT NULL,
    at_ms INTEGER NOT NULL, reason TEXT NOT NULL);
    INSERT INTO revoked_tokens VALUES('legacy-jti-1','unknown',1,'revoked-by-admin');`);
  legacy.close();
  const gate = mkGate({ dbPath });
  const before = gate.admin.inspectRevokedToken("legacy-jti-1");
  assert.equal(before.found, true);
  assert.deepEqual([before.identityId, before.identitySource], [null, "legacy-unresolved"]);
  const r = gate.admin.revokeIdentityToken("legacy-jti-1", "compromised", "lane-a");
  assert.deepEqual([r.identityId, r.identitySource], ["lane-a", "admin-supplied"]);
  assert.equal(gate.admin.inspectRevokedToken("legacy-jti-1").identityId, "lane-a");
  gate.admin.close();
});

// ================= 低1: didBootstrap 明示 =================
t("L1: bootstrap log only when didBootstrap; source uses explicit flag", () => {
  const src = readFileSync(join(here, "gatekeeper6.mjs"), "utf8");
  assert.ok(src.includes("let didBootstrap = false;"));
  assert.ok(src.includes("didBootstrap = true;"));
  assert.ok(src.includes("if (didBootstrap) {"));
  assert.ok(!src.includes(
    "if (requireExternalPin && externalPin === null && allowBootstrapEmptyDb === true) {"),
    "bootstrap log must not re-derive the condition");
  // ピン必須でない通常起動では、フラグ+記録があってもブートストラップ
  // ログは書かれない (実際に許可した経路でのみ記録する)
  let gate = mkGate({ allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
  assert.equal(gate.admin.exportLog()
    .filter((e) => e.type === "bootstrap-empty-db").length, 0);
  gate.admin.close();
  // ブートストラップ経路ではちょうど1件・先頭に記録され、ピン再起動
  // (フラグが残っていても) では追加されない
  const dir = tmp(); const dbPath = join(dir, "gate.db");
  gate = mkGate({ dbPath, requireExternalPin: true, allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
  const pin = gate.admin.exportPin();
  gate.admin.close();
  gate = mkGate({ dbPath, requireExternalPin: true, externalPin: pin,
    allowBootstrapEmptyDb: true,
    bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
  const boots = gate.admin.exportLog().filter((e) => e.type === "bootstrap-empty-db");
  assert.equal(boots.length, 1);
  gate.admin.close();
});

// ================= 低2 + 中2 IPC経路 =================
await ta("L2/M2 IPC: startup example updated; revoke+inspect over IPC", async () => {
  const procSrc = readFileSync(join(here, "gatekeeper-process6.mjs"), "utf8");
  assert.ok(procSrc.includes("node gatekeeper-process6.mjs <config.json>"));
  assert.ok(!procSrc.includes("gatekeeper-process4.mjs"));
  const env = await ipcSetup();
  const { proc } = await env.start();
  try {
    const admin = await createAdminClient({ socketPath: env.socketPath, secret: env.secrets.admin });
    const issued = await admin.issueIdentityToken("lane-a");
    const r = await admin.revokeIdentityToken(issued.jti, "compromised");
    assert.deepEqual([r.identityId, r.identitySource], ["lane-a", "issued-tokens"]);
    const audit = await admin.inspectRevokedToken(issued.jti);
    assert.equal(audit.found, true);
    assert.equal(audit.issuedIdentityId, "lane-a");
    // identityId だけを渡す形 (理由省略) も通る
    const r2 = await admin.revokeIdentityToken("external-jti-ipc", undefined, "lane-a");
    assert.deepEqual([r2.identityId, r2.identitySource], ["lane-a", "admin-supplied"]);
    admin.close();
  } finally { proc.kill(); }
});


console.log(`\n${n}/${n} passed`);

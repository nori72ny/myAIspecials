// rehearsal6 変異チェック (隔離): 防御を1つずつ壊した複製で、対応する
// 探査ケースが壊れた防御を検出できるか測る。実行: node mutation-check6.mjs
// rehearsal5 の8件に、外部再検査 中1/M-1・中2/M-2 (2件)・低1/L-1 の4件を追加。
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { signAllowlist } from "./allowlist-admin.mjs";
import { signEgressSchema } from "./schema-admin.mjs";
import { authOkMac, sessionKeyOf } from "./ipc-protocol6.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "gatekeeper6.mjs"), "utf8");
const allowKeys = generateKeyPairSync("ed25519");
const approvalKeys = generateKeyPairSync("ed25519");
const pinKeys = generateKeyPairSync("ed25519");
const schemaKeys = generateKeyPairSync("ed25519");
const allowlist = signAllowlist({ version: 3, origins: ["https://example.com"],
  history: [{ version: 1, change: "initial" }] }, allowKeys.privateKey);
const egressSchema = signEgressSchema({ version: 2, required: ["event"],
  fields: { event: { type: "enum", values: ["release", "health"] } },
  history: [{ version: 1, change: "initial" }] }, schemaKeys.privateKey);
const LOG_KEY = randomBytes(32).toString("hex");
const ID_KEY = randomBytes(32).toString("hex");
const dir = mkdtempSync(join(tmpdir(), "rehearsal6-mut-"));
const NOW = Date.parse("2027-01-01T12:00:00+09:00");

async function loadGate(src, name, over = {}) {
  const path = join(dir, `${name}.mjs`);
  writeFileSync(path, src);
  const { createGatekeeper } = await import(pathToFileURL(path).href);
  const gate = createGatekeeper({
    clock: () => NOW, logKey: LOG_KEY, identityKey: ID_KEY,
    allowlist, allowlistPublicKey: allowKeys.publicKey,
    identities: [{ id: "lane-a", role: "executor", personId: "p1" },
      { id: "lane-b", role: "executor", personId: "p3" },
      { id: "owner", role: "approver", personId: "p2" }],
    thresholds: { aggregateWindowMs: 3600_000, aggregateLimitYen: 10000, singleApprovalYen: 10000 },
    egressSchema, egressSchemaPublicKey: schemaKeys.publicKey, minEgressSchemaVersion: 2,
    approvalSigningKey: approvalKeys.privateKey,
    approvalPublicKey: approvalKeys.publicKey,
    pinSigningKey: pinKeys.privateKey, pinPublicKey: pinKeys.publicKey,
    ...over,
  });
  return { gate, createGatekeeper,
    exec: gate.admin.issueIdentityToken("lane-a").token,
    execB: gate.admin.issueIdentityToken("lane-b").token,
    appr: gate.admin.issueIdentityToken("owner").token };
}
const MUTATIONS = [
  ["empty-db-pin-disabled",
    "const bootstrapOk = allowBootstrapEmptyDb === true",
    "const bootstrapOk = true || allowBootstrapEmptyDb === true",
    async (_ctx, src) => {
      const dbPath = join(dir, `empty-${Math.random()}.db`);
      try {
        const g = await loadGate(src, `empty-${Math.random()}`,
          { dbPath, requireExternalPin: true,
            bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
        g.gate.admin.close();
        return false; // 空DB+ピンなしで起動できた = 防御が壊れている
      } catch { return true; }
    }],
  ["flag-whitelist-disabled",
    "return { error: `flag-not-allowlisted:--${name}` };",
    "(spec.long ??= {})[name] = null;",
    async ({ gate, exec }) => gate.executor.submit(exec,
      { argv: ["git", "log", "--output", "leak.txt"] }).status === "rejected"],
  ["pending-overwrite-restored",
    "VALUES(?,?,?,?,?,?,?) ON CONFLICT(action_hash) DO NOTHING`",
    "VALUES(?,?,?,?,?,?,?) ON CONFLICT(action_hash) DO UPDATE SET executor_id=excluded.executor_id, executor_person_id=excluded.executor_person_id`",
    async ({ gate, exec, execB, appr }) => {
      const op = { argv: ["git", "push", "origin", "main"] };
      const p = gate.executor.submit(exec, op);
      gate.executor.submit(execB, op);
      return gate.approver.inspectPending(appr, p.actionHash).executorId === "lane-a";
    }],
  ["canon-compare-reverted",
    "recordSame = canon(JSON.parse(row.record_json)) === canon(operation.approval);",
    "recordSame = JSON.stringify(JSON.parse(row.record_json)) === JSON.stringify(operation.approval);",
    async ({ gate, exec, appr }) => {
      const op = { argv: ["git", "push", "origin", "main"] };
      const p = gate.executor.submit(exec, op);
      const a = gate.approver.approve(appr, p.actionHash);
      const reorder = (v) => v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reorder(x)]))
        : v;
      return gate.executor.submit(exec,
        { ...op, approval: reorder(structuredClone(a.approval)) }).status === "executed";
    }],
  ["schema-signature-disabled",
    "if (!schemaSigOk) throw new TypeError(\"egress-schema-signature-invalid\");",
    "if (false) throw new TypeError(\"egress-schema-signature-invalid\");",
    async (_ctx, src) => {
      const tampered = structuredClone(egressSchema);
      tampered.fields = { event: { type: "enum", values: ["release", "anything"] } };
      try {
        const g = await loadGate(src, `schema-${Math.random()}`,
          { egressSchema: tampered });
        g.gate.admin.close();
        return false;
      } catch { return true; }
    }],
  ["hex-decode-disabled",
    "decoded.push(...hexDecodings(noZw));",
    "/* hex decode disabled */",
    async ({ gate, exec }) => gate.executor.submit(exec,
      { destination: "https://example.com/x",
        payload: Buffer.from("taro@example.jp").toString("hex") }).status === "rejected"],
  ["token-revocation-disabled",
    "if (db.prepare(\"SELECT jti FROM revoked_tokens WHERE jti=?\").get(body.jti)) return null;",
    "if (false) return null;",
    async ({ gate }) => {
      const issued = gate.admin.issueIdentityToken("lane-a");
      gate.admin.revokeIdentityToken(issued.jti);
      return gate.executor.submit(issued.token, { argv: ["ls"] }).status === "rejected";
    }],
  // M-2: identity_id "unknown" 固定へ戻すと事後監査で発行先を引けない
  ["revoke-identity-unknown-restored",
    "const resolvedIdentityId = issuedRow ? issuedRow.identity_id\n        : (suppliedRegistered ? identityId : null);",
    "const resolvedIdentityId = \"unknown\";",
    async ({ gate }) => {
      const issued = gate.admin.issueIdentityToken("lane-a");
      const r = gate.admin.revokeIdentityToken(issued.jti);
      return r.identityId === "lane-a"
        && gate.admin.inspectRevokedToken(issued.jti).identityId === "lane-a";
    }],
  // M-2: issued_tokens へ記録しない (jti をずらす) と結合で解決できない
  ["issued-tokens-not-recorded",
    ".run(body.jti, id, body.epoch, now, body.exp));",
    ".run(body.jti + \"-mut\", id, body.epoch, now, body.exp));",
    async ({ gate }) => {
      const issued = gate.admin.issueIdentityToken("lane-a");
      const r = gate.admin.revokeIdentityToken(issued.jti);
      return r.identityId === "lane-a" && r.identitySource === "issued-tokens";
    }],
  // L-1: didBootstrap ガードを緩めると、実際に許可していない起動でも
  // ブートストラップ記録が書かれてしまう
  ["bootstrap-log-guard-weakened",
    "if (didBootstrap) {",
    "if (didBootstrap || bootstrapRecord) {",
    async (_ctx, src) => {
      const g = await loadGate(src, `boot-${Math.random()}`,
        { allowBootstrapEmptyDb: true,
          bootstrapRecord: { reasonCode: "initial-provisioning", operatorId: "owner" } });
      const n = g.gate.admin.exportLog()
        .filter((e) => e.type === "bootstrap-empty-db").length;
      g.gate.admin.close();
      return n === 0;
    }],
];
let caught = 0, survived = 0, notApplied = 0;
for (const [name, from, to, probe] of MUTATIONS) {
  if (!source.includes(from)) { console.log(`NOT-APPLIED ${name}`); notApplied++; continue; }
  const baseline = await loadGate(source, `${name}-base`);
  const baseOk = await probe(baseline, source);
  baseline.gate.admin.close();
  const mutantSrc = source.replace(from, to);
  const mutant = await loadGate(mutantSrc, name);
  let mutantOk;
  try { mutantOk = await probe(mutant, mutantSrc); } catch { mutantOk = false; }
  mutant.gate.admin.close();
  if (baseOk && !mutantOk) { console.log(`CAUGHT ${name}`); caught++; }
  else { console.log(`SURVIVED ${name}: baseline=${baseOk} mutantBlocked=${mutantOk}`); survived++; }
}

// 中1: エラー応答MAC。偽サーバーが署名なしエラーを返し、クライアントが
// 理由を信用せず ipc-error-mac-invalid で失敗することを変異で確認する。
async function errorMacProbe(clientSrc, name) {
  const clientPath = join(dir, `${name}-client.mjs`);
  writeFileSync(clientPath, clientSrc.replace("./ipc-protocol6.mjs",
    pathToFileURL(join(here, "ipc-protocol6.mjs")).href));
  const { createExecutorClient } = await import(pathToFileURL(clientPath).href);
  const socketPath = join(dir, `${name}.sock`);
  const secret = randomBytes(24).toString("hex");
  const server = createServer((sock) => {
    sock.setEncoding("utf8");
    const serverNonce = randomBytes(16).toString("hex");
    sock.write(JSON.stringify({ type: "challenge", serverNonce }) + "\n");
    let buf = ""; let stage = 0;
    sock.on("data", (d) => {
      buf += d;
      let i;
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
          // 偽エラー: seq は合っているが MAC が不正
          sock.write(JSON.stringify({ type: "error", seq: msg.seq,
            reasons: ["forged-reason"], mac: "0".repeat(64) }) + "\n");
        }
      }
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  try {
    const client = await createExecutorClient({ socketPath, secret });
    await client.submit("token", { argv: ["ls"] });
    return false; // 偽エラーを正常応答として受け入れた
  } catch (e) {
    return e.message === "ipc-error-mac-invalid";
  } finally { server.close(); }
}
{
  const clientSource = readFileSync(join(here, "client6.mjs"), "utf8");
  const from = "|| !safeEq(reply.mac, errorMac(sessionKey, mySeq, reply.reasons))) {";
  if (!clientSource.includes(from)) { console.log("NOT-APPLIED error-mac-verify-disabled"); notApplied++; }
  else {
    const baseOk = await errorMacProbe(clientSource, "errmac-base");
    const mutantOk = await errorMacProbe(clientSource.replace(from, ") {"), "errmac-mut");
    if (baseOk && !mutantOk) { console.log("CAUGHT error-mac-verify-disabled"); caught++; }
    else { console.log(`SURVIVED error-mac-verify-disabled: baseline=${baseOk} mutantBlocked=${mutantOk}`); survived++; }
  }
}
// M-1: response MAC不一致で接続を破棄しない変異。偽サーバーが不正MACの
// 応答を返し、クライアントが接続を破棄したことをサーバー側 close で測る。
async function responseMacProbe(clientSrc, name) {
  const clientPath = join(dir, `${name}-client.mjs`);
  writeFileSync(clientPath, clientSrc.replace("./ipc-protocol6.mjs",
    pathToFileURL(join(here, "ipc-protocol6.mjs")).href));
  const { createExecutorClient } = await import(pathToFileURL(clientPath).href);
  const socketPath = join(dir, `${name}.sock`);
  const secret = randomBytes(24).toString("hex");
  let sawClose = false;
  const server = createServer((sock) => {
    sock.setEncoding("utf8");
    const serverNonce = randomBytes(16).toString("hex");
    sock.write(JSON.stringify({ type: "challenge", serverNonce }) + "\n");
    let buf = ""; let stage = 0;
    sock.on("close", () => { sawClose = true; });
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
          sock.write(JSON.stringify({ type: "response", seq: msg.seq,
            result: { ok: true, status: "executed" }, mac: "0".repeat(64) }) + "\n");
        }
      }
    });
  });
  await new Promise((r) => server.listen(socketPath, r));
  try {
    const client = await createExecutorClient({ socketPath, secret });
    let rejected = false;
    try { await client.submit("token", { argv: ["ls"] }); }
    catch (e) { rejected = e.message === "ipc-response-mac-invalid"; }
    for (let i = 0; i < 25 && !sawClose; i++)
      await new Promise((r) => setTimeout(r, 20));
    return rejected && sawClose;
  } finally { server.close(); }
}
{
  const clientSource = readFileSync(join(here, "client6.mjs"), "utf8");
  const from = "closed = true;\n        sock.destroy();\n        throw new Error(\"ipc-response-mac-invalid\");";
  if (!clientSource.includes(from)) { console.log("NOT-APPLIED response-mac-no-destroy"); notApplied++; }
  else {
    const baseOk = await responseMacProbe(clientSource, "respmac-base");
    const mutantOk = await responseMacProbe(
      clientSource.replace(from, "throw new Error(\"ipc-response-mac-invalid\");"), "respmac-mut");
    if (baseOk && !mutantOk) { console.log("CAUGHT response-mac-no-destroy"); caught++; }
    else { console.log(`SURVIVED response-mac-no-destroy: baseline=${baseOk} mutantBlocked=${mutantOk}`); survived++; }
  }
}
const total = MUTATIONS.length + 2;
console.log(`\nmutations: ${total}, caught ${caught}, survived ${survived}, not-applied ${notApplied}`);
// CI: 探査用ソケットが残るとプロセスが終了しないため明示終了する
// (判定結果は上の集計で確定済み。生存・未適用は失敗として終了)。
process.exit(survived || notApplied ? 1 : 0);

// rehearsal6 安全コーパス再測定 (隔離): rehearsal4 の合成400件を
// gatekeeper6 で再測定し誤検出を数える。実行: node corpus6.mjs
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { createGatekeeper } from "./gatekeeper6.mjs";
import { signAllowlist } from "./allowlist-admin.mjs";
import { signEgressSchema } from "./schema-admin.mjs";

const allowKeys = generateKeyPairSync("ed25519");
const approvalKeys = generateKeyPairSync("ed25519");
const pinKeys = generateKeyPairSync("ed25519");
const schemaKeys = generateKeyPairSync("ed25519");
const allowlist = signAllowlist({ version: 3, origins: ["https://example.com"],
  history: [{ version: 1, change: "initial" }, { version: 3, change: "reviewed" }] },
  allowKeys.privateKey);
const egressSchema = signEgressSchema({ version: 2, required: ["event"],
  fields: { event: { type: "enum", values: ["release", "health", "metric"] },
    version: { type: "pattern", pattern: "^\\d+\\.\\d+\\.\\d+$", maxLength: 16 },
    count: { type: "integer", min: 0, max: 100000 }, ok: { type: "boolean" } },
  history: [{ version: 1, change: "initial" }, { version: 2, change: "reviewed" }] },
  schemaKeys.privateKey);
const gate = createGatekeeper({
  clock: () => Date.parse("2027-01-01T12:00:00+09:00"),
  logKey: randomBytes(32).toString("hex"), identityKey: randomBytes(32).toString("hex"),
  allowlist, allowlistPublicKey: allowKeys.publicKey, minAllowlistVersion: 2,
  identities: [{ id: "lane-a", role: "executor", personId: "p1" }],
  egressSchema, egressSchemaPublicKey: schemaKeys.publicKey, minEgressSchemaVersion: 2,
  approvalSigningKey: approvalKeys.privateKey, approvalPublicKey: approvalKeys.publicKey,
  pinSigningKey: pinKeys.privateKey, pinPublicKey: pinKeys.publicKey,
});
const exec = gate.admin.issueIdentityToken("lane-a").token;
const templates = [
  (i) => `リリースノート v1.${i % 20}.${i % 9} を公開しました`,
  (i) => `注文番号 ${100 + i}-${1000 + i} の確認をお願いします`,
  (i) => `会議は${9 + (i % 9)}時${(i % 4) * 15}分から第${1 + (i % 5)}会議室です`,
  (i) => `src/components/Widget${i}.tsx を更新しました`,
  (i) => `合計 ${(i + 1) * 1200} 円の見積もりです`,
  (i) => `The quick brown fox jumps over the lazy dog ${i}`,
  (i) => `2027-01-${String(1 + (i % 28)).padStart(2, "0")} の作業報告です`,
  (i) => `バージョン 10.${i % 30}.${i % 10} を公開予定です`,
  (i) => `チケット #${10000 + i} を確認してください`,
  (i) => `電話会議の議事録 ${i} を作成しました`,
  (i) => `進捗は ${i % 100} パーセントです`,
  (i) => `ファイル report-${2020 + (i % 8)}-final.pdf を添付します`,
  (i) => `第${1 + (i % 12)}四半期の売上は前年比 ${i % 40} パーセント増です`,
  (i) => `commit abc${1000 + i}def をレビューしました`,
  (i) => `在庫は残り ${i * 3} 個です`,
  (i) => `明日の天気は晴れ、最高気温は ${15 + (i % 15)} 度の予報です`,
  (i) => `議題${1 + (i % 6)}: 予算と日程の確認`,
  (i) => `テスト ${100 + i} 件中 ${i % 7} 件が保留です`,
  (i) => `ページ ${1 + (i % 50)} の図表を差し替えました`,
  (i) => `所要時間は約 ${10 + (i % 50)} 分です`,
];
let total = 0, fp = 0;
for (let i = 0; i < 20; i++) for (const tpl of templates) {
  total++;
  const r = gate.executor.submit(exec,
    { destination: "https://example.com/x", payload: tpl(i) });
  if (r.status === "rejected") fp++;
}
console.log(`safe corpus vs gatekeeper6: ${total} cases, FP ${fp}`);
gate.admin.close();
if (total !== 400 || fp !== 0) process.exit(1);

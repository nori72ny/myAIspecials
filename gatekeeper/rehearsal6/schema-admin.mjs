// 構造化送信スキーマ管理ツール (信頼側のみ)。門番モジュールからは import
// しない。版管理+変更履歴つきスキーマへ Ed25519 署名する。鍵はテスト用
// 一時鍵のみ。署名対象は gatekeeper6.mjs の検証と同一の canon 形式:
// ["egress-schema", version, required(sorted), fields, history]
import { sign as cryptoSign } from "node:crypto";
function canon(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",")}}`;
}
export function signEgressSchema({ version, required = [], fields, history }, privateKey) {
  if (!Number.isInteger(version) || version < 1) throw new TypeError("version-required");
  if (!fields || typeof fields !== "object" || !Object.keys(fields).length)
    throw new TypeError("fields-required");
  if (!Array.isArray(history) || !history.length) throw new TypeError("history-required");
  const body = canon(["egress-schema", version, [...required].sort(), fields, history]);
  const signature = cryptoSign(null, Buffer.from(body), privateKey).toString("base64");
  return Object.freeze({ version, required: [...required], fields, history: [...history], signature });
}

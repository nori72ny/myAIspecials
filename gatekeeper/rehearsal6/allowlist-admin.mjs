// 許可リスト管理ツール (信頼側のみ)。門番モジュールからは import しない。
// 版管理+変更履歴つき許可リストへ Ed25519 署名する。鍵はテスト用一時鍵のみ。
import { sign as cryptoSign } from "node:crypto";
function canon(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",")}}`;
}
export function signAllowlist({ version, origins, history }, privateKey) {
  if (!Number.isInteger(version) || version < 1) throw new TypeError("version-required");
  if (!Array.isArray(origins) || !origins.length) throw new TypeError("origins-required");
  if (!Array.isArray(history) || !history.length) throw new TypeError("history-required");
  const body = canon([version, [...origins].sort(), history]);
  const signature = cryptoSign(null, Buffer.from(body), privateKey).toString("base64");
  return Object.freeze({ version, origins: [...origins], history: [...history], signature });
}

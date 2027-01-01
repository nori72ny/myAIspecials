// 秘密・個人情報の混入走査 (gatekeeper/ と gatekeeper-ci.yml のみ)。
// 検出器の正規表現リテラル自体は実トークン形ではないため一致しない。
// 合成の taro@example.jp はテスト用ダミーとして許可する。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const roots = [join(here, ".."), join(here, "..", "..", ".github", "workflows", "gatekeeper-ci.yml")];
const patterns = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/],
  ["github-pat", /\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["openai-style-key", /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["bearer-token", /\bBearer\s+[A-Za-z0-9._-]{20,}\b/],
  ["email", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ["jp-phone", /\b0[789]0-\d{4}-\d{4}\b/],
  ["card-number", /\b(?:\d[ -]?){15}\d\b/],
];
const allow = [/taro@example\.jp/];

function files(path) {
  const st = statSync(path);
  if (st.isFile()) return [path];
  return readdirSync(path).flatMap((name) => files(join(path, name)));
}

let scanned = 0;
const hits = [];
for (const root of roots) {
  for (const file of files(root)) {
    scanned++;
    const text = readFileSync(file, "utf8");
    for (const [name, re] of patterns) {
      for (const m of text.matchAll(new RegExp(re, "g"))) {
        if (allow.some((a) => a.test(m[0]))) continue;
        // カード番号形は長い数値リテラル・時刻定数との誤検出を避け、
        // 区切り付き (4-4-4-4) の形だけを対象にする。
        if (name === "card-number" && !/^\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}$/.test(m[0])) continue;
        hits.push(`${name}: ${file}`);
      }
    }
  }
}
console.log(`secret-scan: ${scanned} files, hits ${hits.length}`);
for (const h of hits) console.log(`HIT ${h}`);
if (hits.length) process.exit(1);

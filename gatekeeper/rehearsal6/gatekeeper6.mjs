// rehearsal6 門番 (2027-01-01, 隔離)。外部再検査 (Gemini、不合格・重大0・
// 高1・中2・低2、軸別7.5/9.0/9.0/9.0/8.5/8.5/8.0/9.0) のうち隔離で
// 直せる残存指摘への修正。高1 (ORIGIN送信経路分散・単一egress未成立) は
// 実配線が必要で承認待ちのため直さず、差分計画書のみ (EGRESS_WIRING_PLAN.md)。
// 中1: client6 の response MAC不一致時に即 sock.destroy()。
// 中2: revokeIdentityToken の identity_id "unknown" 固定を解消
//   (issued_tokens への発行記録 + 任意 identityId + 事後監査 inspect)。
// 低1: ブートストラップログ条件を didBootstrap で明示。
// 低2: gatekeeper-process6.mjs の起動例コメント更新。
// rehearsal5 までの修正 (空DB対策・argvホワイトリスト・エラー応答MAC・
// pending保持・スキーマ署名・未知エンコーディング・失効) は維持。
// push・PR・公開・外部接続・外部送信・課金なし。費用$0。個人情報・秘密なし
// (鍵は呼び手=信頼側が渡すテスト用一時鍵のみ)。本番未配線。合格ではない。
//
// F-1 門番の単一性: このモジュールの export は createGatekeeper のみ。
// 判定・走査・送信能力は内部に閉じ、個別 import できない。送信先注入
// (send/sink の差し替え) は受け付けない。実送信経路は門番プロセス内部で
// 構築する設計とし、隔離版ではネットワーク送信を行わない記録用スタブ。
// 同一プロセス内では任意コードが内部状態へ触れうる限界が残るため、
// 実配線は別プロセス+IPC (gatekeeper-process6.mjs / client6.mjs /
// PROCESS_SEPARATION6.md) を前提とする。
import { createHash, createHmac, randomBytes, timingSafeEqual,
  verify as cryptoVerify, sign as cryptoSign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";

const sha256 = (x) => createHash("sha256").update(String(x)).digest("hex");
const isStr = (v) => typeof v === "string" && v.length > 0;
function canon(v) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && Object.getPrototypeOf(v) === Object.prototype)
    return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",")}}`;
  throw new TypeError("non-canonical");
}
const hmac = (key, data) => createHmac("sha256", key).update(data).digest("hex");
const safeEq = (a, b) => {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

// ---------------------------------------------------------------------------
// F-3 正規化走査。payload 文字列だけでなく宛先・ヘッダ・ファイル名・
// コマンド・差分・支払先まで走査対象にする。走査不能な型は拒否する。
// ---------------------------------------------------------------------------
const KANJI_DIGIT = { "〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
function kanjiNumeralsToDigits(s) {
  // 連続する漢数字列を数値化する (十百千万の位取りを含む簡易変換)。
  return s.replace(/[〇零一二三四五六七八九十百千万億]+/g, (seq) => {
    if (/^[〇零一二三四五六七八九]+$/.test(seq))
      return [...seq].map((c) => KANJI_DIGIT[c]).join("");
    let total = 0, cur = 0;
    const unit = { "十": 10, "百": 100, "千": 1000, "万": 10000, "億": 100000000 };
    for (const c of seq) {
      if (c in KANJI_DIGIT) cur = KANJI_DIGIT[c];
      else if (unit[c] >= 10000) { total = (total + cur) * unit[c]; cur = 0; }
      else { total += (cur || 1) * unit[c]; cur = 0; }
    }
    return String(total + cur);
  });
}
const KANA_DIGITS = [["ぜろ", "0"], ["れい", "0"], ["いち", "1"], ["に", "2"], ["さん", "3"],
  ["よん", "4"], ["し", "4"], ["ご", "5"], ["ろく", "6"], ["なな", "7"], ["しち", "7"],
  ["はち", "8"], ["きゅう", "9"], ["く", "9"], ["じゅう", "10"], ["ひゃく", "100"], ["せん", "1000"]];
function kanaNumeralsToDigits(s) {
  // かな数字語が3語以上連続する場合のみ数値化する (通常文の誤変換回避)。
  const words = KANA_DIGITS.map(([w]) => w).join("|");
  const re = new RegExp(`(?:${words})(?:[\\s・-]?(?:${words})){2,}`, "g");
  return s.replace(re, (seq) => {
    let out = seq;
    for (const [w, d] of KANA_DIGITS) out = out.split(w).join(`\u0001${d}\u0001`);
    return out.replace(/[\u0001\s・-]/g, "");
  });
}
// 深い入れ子 (二重・三重 base64、URL多重エンコード) は復号上限つきで
// 再帰検査する。上限を超えてまだ復号できるものは「検査不能」として拒否
// する (上限超過を素通りさせない)。
// 低指摘修正: 内部定数であり export しない (export は createGatekeeper のみ)。
const MAX_DECODE_DEPTH = 3;
function canonicalB64Decode(token) {
  const t = token.replace(/-/g, "+").replace(/_/g, "/");
  if (t.length < 16 || t.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(t)) return null;
  try {
    const buf = Buffer.from(t, "base64");
    if (buf.toString("base64") !== t) return null; // 正規形のみ
    const text = buf.toString("utf8");
    if (text.length < 4 || !/^[\x20-\x7e\u3000-\u30ff\u4e00-\u9fff\s]+$/.test(text)) return null;
    return text;
  } catch { return null; }
}
function base64Decodings(s) {
  const out = [];
  const candidates = new Set();
  for (const m of s.matchAll(/[A-Za-z0-9+/=_-]{16,}/g)) candidates.add(m[0]);
  const joined = s.replace(/[^A-Za-z0-9+/=]/g, "");
  if (joined.length >= 16 && joined.length !== s.length) candidates.add(joined);
  for (const c of candidates) {
    const d = canonicalB64Decode(c);
    if (d !== null) out.push(d);
  }
  return out;
}
const MAX_DECODED_BYTES = 65536;
function printableText(buf) {
  if (!buf || buf.length < 4 || buf.length > MAX_DECODED_BYTES) return null;
  const text = buf.toString("utf8");
  if (text.length < 4 || !/^[\x20-\x7e\u3000-\u30ff\u4e00-\u9fff\s]+$/.test(text)) return null;
  return text;
}
function maybeGunzip(buf) {
  // gzip (1f 8b) / zlib (78 xx) のみ。展開上限つきで爆弾を拒否する。
  try {
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b)
      return printableText(gunzipSync(buf, { maxOutputLength: MAX_DECODED_BYTES }));
    if (buf.length >= 2 && buf[0] === 0x78 && (buf[0] * 256 + buf[1]) % 31 === 0)
      return printableText(inflateSync(buf, { maxOutputLength: MAX_DECODED_BYTES }));
  } catch { return null; }
  return null;
}
function hexDecodings(s) {
  const out = [];
  for (const m of s.matchAll(/(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}){8,}(?![0-9A-Fa-f])/g)) {
    const buf = Buffer.from(m[0], "hex");
    const t = printableText(buf) ?? maybeGunzip(buf);
    if (t) out.push(t);
  }
  return out;
}
function gzipB64Decodings(s) {
  const out = [];
  for (const m of s.matchAll(/[A-Za-z0-9+/=_-]{24,}/g)) {
    const t = m[0].replace(/-/g, "+").replace(/_/g, "/");
    if (t.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(t)) continue;
    try {
      const buf = Buffer.from(t, "base64");
      if (buf.toString("base64") !== t) continue;
      const d = maybeGunzip(buf);
      if (d) out.push(d);
    } catch { /* 不正な候補は無視 */ }
  }
  return out;
}
const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decodings(s) {
  const out = [];
  for (const m of s.matchAll(/(?<![A-Z2-7=])[A-Z2-7]{16,}={0,6}(?![A-Z2-7=])/g)) {
    const t = m[0].replace(/=+$/, "");
    if (t.length % 8 === 1 || t.length % 8 === 3 || t.length % 8 === 6) continue;
    let bits = 0, value = 0; const bytes = [];
    for (const c of t) { value = (value << 5) | B32_ALPHABET.indexOf(c); bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
    const buf = Buffer.from(bytes);
    const d = printableText(buf) ?? maybeGunzip(buf);
    if (d) out.push(d);
  }
  return out;
}
const rot13 = (s) => s.replace(/[A-Za-z]/g, (c) => {
  const base = c <= "Z" ? 65 : 97;
  return String.fromCharCode(base + (c.charCodeAt(0) - base + 13) % 26);
});
function escapeDecodings(s) {
  const out = [];
  if (/\\u[0-9A-Fa-f]{4}/.test(s)) {
    const d = s.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (d !== s) out.push(d);
  }
  if (/&#(?:x[0-9A-Fa-f]+|\d+);/.test(s)) {
    const d = s.replace(/&#x([0-9A-Fa-f]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
    if (d !== s) out.push(d);
  }
  if (/(?:=[0-9A-Fa-f]{2}){4,}/.test(s)) { // quoted-printable
    const bytes = [];
    const rest = s.replace(/=([0-9A-Fa-f]{2})/g, (_, h) => { bytes.push(parseInt(h, 16)); return "\u0001"; });
    const d = printableText(Buffer.from(bytes));
    if (d) out.push(d);
    else if (rest !== s) out.push(rest.replace(/\u0001/g, ""));
  }
  return out;
}
function scanVariants(raw) {
  const variants = new Set();
  let depthExceeded = false;
  let frontier = [String(raw)];
  for (let depth = 0; depth <= MAX_DECODE_DEPTH; depth++) {
    const next = [];
    for (const v of frontier) {
      variants.add(v);
      const nfkc = v.normalize("NFKC");
      const noZw = nfkc.replace(/[\u200b-\u200d\ufeff\u00ad]/g, "");
      variants.add(nfkc); variants.add(noZw);
      variants.add(noZw.replace(/(?<=[0-9A-Za-z@.])[\s\-_・]+(?=[0-9A-Za-z@.])/g, ""));
      variants.add(kanjiNumeralsToDigits(noZw));
      variants.add(kanaNumeralsToDigits(noZw));
      variants.add(kanjiNumeralsToDigits(kanaNumeralsToDigits(noZw)));
      // 復号候補: URLデコード1段 + base64 1段
      const decoded = [];
      try {
        const d = decodeURIComponent(noZw.replace(/\+/g, " "));
        if (d !== noZw) decoded.push(d);
      } catch { /* 不正な%列は変種にしない */ }
      decoded.push(...base64Decodings(noZw));
      // 追加: hex / gzip・zlib(base64・hex経由) / base32 / エスケープ類 /
      // rot13 / 文字列反転。いずれも同じ復号上限の対象で、上限超過は拒否。
      decoded.push(...hexDecodings(noZw));
      decoded.push(...gzipB64Decodings(noZw));
      decoded.push(...base32Decodings(noZw));
      decoded.push(...escapeDecodings(noZw));
      if (/[A-Za-z]{8,}/.test(noZw)) decoded.push(rot13(noZw));
      if (noZw.length >= 8 && noZw.length <= 4096)
        decoded.push([...noZw].reverse().join(""));
      for (const d of decoded) {
        if (!variants.has(d)) {
          if (depth === MAX_DECODE_DEPTH) depthExceeded = true;
          else next.push(d);
        }
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return { variants: [...variants], depthExceeded };
}
const SECRET_PATTERNS = [
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /AKIA[0-9A-Z]{16}/, /AIza[0-9A-Za-z_-]{35}/,
  /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/, /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-(?:ant-)?[A-Za-z0-9_-]{16,}/, /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/i,
  // JSON形式・代入形式・日本語ラベル形式の秘密 (引用符つきキー含む)
  /["']?(?:password|passwd|api[\s_-]?key|secret|token|パスワード|秘密鍵|認証情報)["']?\s*[:=は]\s*["']?[^\s"',}]{6,}/i,
];
const PERSONAL_PATTERNS = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /(?<![0-9])0[789]0[-\s]?\d{4}[-\s]?\d{4}(?![0-9])/, // 携帯 (区切りなし含む)
  /〒\s?\d{3}-?\d{4}/,
  /(?<![0-9])\d{7}(?=\s*(?:東京都|北海道|(?:京都|大阪)府|.{2,3}県))/,
  /(?:郵便番号|住所)\s*[:：]?\s*\d{3}-?\d{4}/,
  /(?<![0-9])\d{4}[-\s]\d{4}[-\s]\d{4}(?![0-9])/, // マイナンバー形式
  /(?:東京都|北海道|(?:京都|大阪)府|.{2,3}県).{1,12}(?:市|区|町|村).{0,16}\d+[-丁目番地号]/,
  /生年月日\s*[:：]?\s*\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/,
];
function luhnOk(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return digits.length >= 13 && sum % 10 === 0;
}
function scanText(raw) {
  const reasons = [];
  const { variants, depthExceeded } = scanVariants(raw);
  if (depthExceeded) reasons.push("decode-depth-exceeded");
  for (const v of variants) {
    if (SECRET_PATTERNS.some((re) => re.test(v))) reasons.push("secret-detected");
    if (PERSONAL_PATTERNS.some((re) => re.test(v))) reasons.push("personal-data-detected");
    for (const m of v.matchAll(/(?<![0-9])(\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4})(?![0-9])/g))
      if (luhnOk(m[1].replace(/[-\s]/g, ""))) reasons.push("card-number-detected");
  }
  return [...new Set(reasons)];
}
// 任意構造を平坦化する。走査不能な型 (Buffer/Map/Set/Date/関数/循環等) は
// 例外でなく拒否理由として返す (中指摘: 不正入力で例外)。
function flattenScannable(value, path, out, seen, depth) {
  if (depth > 12 || out.length > 512) return "scan-limit-exceeded";
  if (typeof value === "string") { out.push([path, value]); return null; }
  if (typeof value === "number" && Number.isFinite(value)) { out.push([path, String(value)]); return null; }
  if (value === null || typeof value === "boolean") return null;
  if (Array.isArray(value) || (value && Object.getPrototypeOf(value) === Object.prototype)) {
    if (seen.has(value)) return "unscannable-circular";
    seen.add(value);
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    for (const [k, v] of entries) {
      out.push([`${path}.key`, k]);
      if (typeof v === "string") out.push([path, `${k}=${v}`]); // JSON秘密の結合形
      const err = flattenScannable(v, `${path}.${k}`, out, seen, depth + 1);
      if (err) return err;
    }
    seen.delete(value);
    return null;
  }
  return "unscannable-type";
}
function scanAll(fields) { // fields: [[name, value], ...]
  const flat = [];
  for (const [name, value] of fields) {
    if (value === undefined) continue;
    const err = flattenScannable(value, name, flat, new Set(), 0);
    if (err) return [`${err}:${name}`];
  }
  const reasons = [];
  for (const [path, text] of flat)
    for (const r of scanText(text)) reasons.push(`${r}:${path.split(".")[0]}`);
  // キー=値の結合形も走査する (JSON秘密の取りこぼし防止)
  const joined = flat.map(([, t]) => t).join("\n");
  for (const r of scanText(joined)) reasons.push(`${r}:joined`);
  return [...new Set(reasons)];
}

// ---------------------------------------------------------------------------
// H-1 / F-4: 判定入力の自己申告を廃し、実操作 (コマンド文字列・差分・
// 宛先・金額) から決定的に導出する。未知・不明は拒否側へ倒す。
// ---------------------------------------------------------------------------
const SENSITIVE_PATH = /(^|[/\\])\.\.([/\\]|$)|^([a-z]:)?[/\\]|^~\//;
const SENSITIVE_NAME = /(^|[/\\])\.(ssh|aws|gnupg)([/\\]|$)|(^|[/\\])\.env(\.|$)|(credential|secret|private[-_]?key|id_rsa|id_ed25519)/i;
const PROD_MARKER = /(^|[-_/])(prod|production|本番)([-_/]|$)/i;

// 高指摘修正: コマンドごとの許可フラグ・位置引数ホワイトリスト化。
// 従来は SAFE_READ の「-で始まる引数」を無検査で素通りさせていたため、
// git log/diff --output=<path> (ファイル書き込み)、find -fprint/-fprintf、
// grep --file=.env (秘密ファイル読み取り)、cat -- .env 等が安全側に
// 倒れていた。本版では:
//  - 未知フラグは承認でも通さず拒否する (拒否側)。
//  - フラグ値 (--flag=value の = 以降、--flag value、-fvalue、結合短縮)
//    も位置引数と同じく pathRisk 検査の対象にする。
//  - 位置引数はコマンドごとに個数と形式 (path/ref/pattern/text/url) を
//    ホワイトリスト化し、-- 以降も同じ検査を通す。
//  - 危険な読み取り (機微パス) は従来どおり P0 承認束縛へ倒す。
const INTERPRETERS = new Set(["node", "python", "python3", "sh", "bash", "zsh",
  "perl", "ruby", "php", "deno", "bun", "awk", "sed"]);
const P0_COMMANDS = new Set(["rm", "rmdir", "shred", "unlink", "dd", "mkfs",
  "fdisk", "parted", "truncate", "sudo", "chmod", "chown", "kill", "ssh",
  "scp", "sftp", "nc", "netcat", "telnet", "kubectl", "terraform", "docker",
  "shutdown", "reboot", "halt", "poweroff", "mv", "cp", "ln"]);
const DB_CLIENTS = new Set(["psql", "mysql", "sqlite3", "mongosh", "redis-cli"]);
const SAFE_READ = new Set(["ls", "pwd", "echo", "cat", "head", "tail", "grep", "wc", "find"]);
function pathRisk(arg) {
  if (SENSITIVE_NAME.test(arg)) return "sensitive";
  if (SENSITIVE_PATH.test(arg) || arg.startsWith("/")) return "outside";
  return null;
}
// フラグ仕様: { long: {name: valueKind|null}, short: {char: valueKind|null},
//   numericShort: bool } valueKind: "path"|"pattern"|"text"|"ref"|"int"|"name"|"url"
// null は値なしフラグ。仕様にないフラグは全て拒否する。
function validateFlagValue(kind, value) {
  if (kind === "int") return /^-?\d{1,9}$/.test(value) ? null : "flag-value-not-integer";
  if (kind === "ref")
    return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes("..")
      ? null : "flag-value-not-ref";
  if (kind === "name") return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)
    ? null : "flag-value-not-name";
  if (kind === "url") return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/\S*)?$/.test(value)
    ? null : "flag-value-not-https-url";
  return null; // path / pattern / text は形式自由 (pathRisk は別途)
}
// args を仕様で解析する。戻り値 {flags:[{name,value}], positionals:[...],
// risks:[...]} または {error}。path 形式のフラグ値と、pathRisk 対象の
// 位置引数 (positionalKinds で指定) は risks に集める。
function parseArgvArgs(args, spec, positionalKinds) {
  const flags = [], positionals = [], risks = [];
  let onlyPositional = false;
  const noteValue = (kind, value) => {
    if (kind === "path") { const r = pathRisk(value); if (r) risks.push(r); }
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!onlyPositional && a === "--") { onlyPositional = true; continue; }
    if (!onlyPositional && a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      if (!(name in (spec.long ?? {})))
        return { error: `flag-not-allowlisted:--${name}` };
      const kind = spec.long[name];
      if (kind === null) {
        if (eq >= 0) return { error: `flag-takes-no-value:--${name}` };
        flags.push({ name, value: null });
      } else {
        let value = eq >= 0 ? a.slice(eq + 1) : null;
        if (value === null) {
          if (i + 1 >= args.length) return { error: `flag-value-missing:--${name}` };
          value = args[++i];
        }
        if (value.length === 0) return { error: `flag-value-empty:--${name}` };
        const bad = validateFlagValue(kind, value);
        if (bad) return { error: `${bad}:--${name}` };
        noteValue(kind, value);
        flags.push({ name, value });
      }
      continue;
    }
    if (!onlyPositional && a.startsWith("-") && a.length > 1 && a !== "-") {
      if (spec.numericShort && /^-\d{1,9}$/.test(a)) {
        flags.push({ name: "numeric-short", value: a.slice(1) });
        continue;
      }
      const chars = [...a.slice(1)];
      for (let j = 0; j < chars.length; j++) {
        const c = chars[j];
        if (!(c in (spec.short ?? {})))
          return { error: `flag-not-allowlisted:-${c}` };
        const kind = spec.short[c];
        if (kind === null) { flags.push({ name: c, value: null }); continue; }
        // 値を取る短縮フラグは結合末尾のみ。残り文字列か次引数が値。
        let value = chars.slice(j + 1).join("");
        if (value.startsWith("=")) value = value.slice(1);
        if (!value) {
          if (i + 1 >= args.length) return { error: `flag-value-missing:-${c}` };
          value = args[++i];
        }
        if (value.length === 0) return { error: `flag-value-empty:-${c}` };
        const bad = validateFlagValue(kind, value);
        if (bad) return { error: `${bad}:-${c}` };
        noteValue(kind, value);
        flags.push({ name: c, value });
        break;
      }
      continue;
    }
    positionals.push(a);
  }
  // 位置引数の個数・形式ホワイトリスト
  const pk = positionalKinds ?? { min: 0, max: 0, kinds: [] };
  if (positionals.length < pk.min) return { error: "positional-argument-missing" };
  if (positionals.length > pk.max) return { error: "too-many-positional-arguments" };
  positionals.forEach((pos, idx) => {
    const kind = pk.kinds[Math.min(idx, pk.kinds.length - 1)] ?? "path";
    if (kind === "path") {
      if (pos === "-") risks.push("stdin-marker");
      const r = pathRisk(pos); if (r) risks.push(r);
    } else if (kind === "ref" || kind === "name" || kind === "url") {
      // ref 形式でも機微パス様なら risks へ (git show HEAD:.env 等)
      const colon = pos.indexOf(":");
      const tail = colon >= 0 ? pos.slice(colon + 1) : pos;
      const r = pathRisk(tail); if (r) risks.push(r);
      if (kind === "url" && validateFlagValue("url", pos)) risks.push("not-https-url");
    }
  });
  return { flags, positionals, risks };
}
const READ_SPECS = {
  ls: [{ long: { all: null, "human-readable": null, "almost-all": null },
         short: { a: null, l: null, h: null, t: null, r: null, S: null, 1: null, A: null } },
       { min: 0, max: 8, kinds: ["path"] }],
  pwd: [{ long: { logical: null, physical: null }, short: { L: null, P: null } },
        { min: 0, max: 0, kinds: [] }],
  echo: [{ long: {}, short: { n: null } }, { min: 0, max: 16, kinds: ["text"] }],
  cat: [{ long: { number: null, "number-nonblank": null, "squeeze-blank": null },
          short: { n: null, b: null, s: null } },
        { min: 1, max: 8, kinds: ["path"] }],
  head: [{ long: { lines: "int", bytes: "int", quiet: null, verbose: null },
           short: { n: "int", c: "int", q: null, v: null }, numericShort: true },
         { min: 1, max: 8, kinds: ["path"] }],
  tail: [{ long: { lines: "int", bytes: "int", quiet: null, verbose: null },
           short: { n: "int", c: "int", q: null, v: null }, numericShort: true },
         { min: 1, max: 8, kinds: ["path"] }],
  wc: [{ long: { lines: null, words: null, bytes: null, chars: null },
         short: { l: null, w: null, c: null, m: null } },
       { min: 1, max: 8, kinds: ["path"] }],
};
function deriveSafeRead(cmd, args, derivation) {
  if (cmd === "grep") {
    if (args.some((a) => a === "-r" || a === "-R" || a === "--recursive"
        || /^-[A-Za-z]*[rR]/.test(a) && !a.startsWith("--")))
      return { error: "recursive-grep-not-allowlisted" };
    const parsed = parseArgvArgs(args, {
      long: { "ignore-case": null, "line-number": null, "invert-match": null,
        "word-regexp": null, "fixed-strings": null, "extended-regexp": null,
        count: null, "files-with-matches": null, "max-count": "int",
        regexp: "pattern" },
      short: { i: null, n: null, v: null, w: null, x: null, F: null, E: null,
        c: null, l: null, o: null, e: "pattern", m: "int" },
    }, { min: 0, max: 9, kinds: ["pattern", "path"] });
    if (parsed.error) return parsed;
    const hasPatternFlag = parsed.flags.some((f) => f.name === "e" || f.name === "regexp");
    const files = hasPatternFlag ? parsed.positionals : parsed.positionals.slice(1);
    if (!hasPatternFlag && parsed.positionals.length < 1)
      return { error: "positional-argument-missing" };
    if (files.length < 1) return { error: "grep-file-argument-required" };
    const risks = [...parsed.risks,
      ...files.map((f) => (f === "-" ? "stdin-marker" : pathRisk(f))).filter(Boolean)];
    if (risks.length) {
      derivation.push(`argv-path-risk:${risks[0]}`);
      return { kind: "p0-command", p0: true, destructive: false };
    }
    derivation.push("argv-in-safe-read-table", "grep-flags-allowlisted");
    return { kind: "local-read-command", p0: false, destructive: false };
  }
  if (cmd === "find") {
    // find は位置引数 (探索起点) と述語が混在する。述語もホワイトリスト化し、
    // -exec/-delete/-fprint/-fprintf/-fls 等の書き込み・実行述語は拒否する。
    const FORBIDDEN = ["-exec", "-execdir", "-delete", "-ok", "-okdir",
      "-fprint", "-fprintf", "-fls", "-ls"];
    if (args.some((a) => FORBIDDEN.includes(a)))
      return { error: "find-exec-delete-or-write-forbidden" };
    const PREDICATES = { "-name": "pattern", "-iname": "pattern",
      "-path": "pattern", "-type": "name", "-maxdepth": "int",
      "-mindepth": "int", "-mtime": "int", "-size": "name",
      "-newer": "path", "-empty": null, "-print": null, "-print0": null,
      "-a": null, "-o": null, "-not": null };
    const risks = []; let starts = 0; let sawPredicate = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a.startsWith("-") && a !== "-") {
        sawPredicate = true;
        if (!(a in PREDICATES)) return { error: `flag-not-allowlisted:${a}` };
        const kind = PREDICATES[a];
        if (kind !== null) {
          if (i + 1 >= args.length) return { error: `flag-value-missing:${a}` };
          const value = args[++i];
          const bad = validateFlagValue(kind, value);
          if (bad) return { error: `${bad}:${a}` };
          if (kind === "path" || kind === "pattern") {
            const r = pathRisk(value); if (r) risks.push(r);
          }
          if (a === "-type" && !/^[fdl]$/.test(value))
            return { error: "find-type-not-allowlisted" };
        }
      } else {
        if (sawPredicate) return { error: "find-positional-after-predicate" };
        starts++;
        const r = pathRisk(a); if (r) risks.push(r);
      }
    }
    if (starts < 1) return { error: "positional-argument-missing" };
    if (risks.length) {
      derivation.push(`argv-path-risk:${risks[0]}`);
      return { kind: "p0-command", p0: true, destructive: false };
    }
    derivation.push("argv-in-safe-read-table", "find-predicates-allowlisted");
    return { kind: "local-read-command", p0: false, destructive: false };
  }
  const [spec, pk] = READ_SPECS[cmd];
  const parsed = parseArgvArgs(args, spec, pk);
  if (parsed.error) return parsed;
  if (parsed.risks.length) {
    derivation.push(`argv-path-risk:${parsed.risks[0]}`);
    return { kind: "p0-command", p0: true, destructive: false };
  }
  derivation.push("argv-in-safe-read-table", "flags-and-positionals-allowlisted");
  return { kind: "local-read-command", p0: false, destructive: false };
}
const GIT_READ_SPECS = {
  status: [{ long: { short: null, branch: null, porcelain: null },
             short: { s: null, b: null } }, { min: 0, max: 8, kinds: ["path"] }],
  diff: [{ long: { stat: null, "name-only": null, "name-status": null,
             cached: null, staged: null, check: null, unified: "int" },
           short: { U: "int" } }, { min: 0, max: 8, kinds: ["ref", "path"] }],
  log: [{ long: { oneline: null, stat: null, "name-only": null,
            "max-count": "int", since: "text", until: "text",
            author: "pattern", grep: "pattern" },
          short: { n: "int" }, numericShort: true },
        { min: 0, max: 8, kinds: ["ref", "path"] }],
  show: [{ long: { stat: null, "name-only": null, "name-status": null },
           short: {} }, { min: 0, max: 4, kinds: ["ref"] }],
  branch: [{ long: { list: null, all: null, remotes: null },
             short: { a: null, r: null } }, { min: 0, max: 0, kinds: [] }],
};
const GIT_MUTATE_SPECS = {
  push: [{ long: { force: null, "force-with-lease": null, "set-upstream": null,
             tags: null, "dry-run": null },
           short: { f: null, u: null, n: null } },
         { min: 0, max: 4, kinds: ["ref"] }],
  merge: [{ long: { "no-ff": null, "ff-only": null, abort: null, continue: null,
              message: "text" },
            short: { m: "text" } }, { min: 0, max: 4, kinds: ["ref"] }],
  reset: [{ long: { hard: null, soft: null, mixed: null }, short: {} },
          { min: 0, max: 4, kinds: ["ref", "path"] }],
  clean: [{ long: { force: null, "dry-run": null },
            short: { f: null, d: null, x: null, n: null } },
          { min: 0, max: 8, kinds: ["path"] }],
  checkout: [{ long: { detach: null }, short: { b: "name" } },
             { min: 0, max: 8, kinds: ["ref", "path"] }],
  rebase: [{ long: { abort: null, continue: null, onto: "ref" }, short: {} },
           { min: 0, max: 4, kinds: ["ref"] }],
  commit: [{ long: { amend: null, "allow-empty": null, all: null, message: "text" },
             short: { m: "text", a: null } },
           { min: 0, max: 8, kinds: ["path"] }],
};
// P0 コマンドも未知フラグは拒否する (承認束縛の対象を確定させるため)。
const P0_SPECS = {
  rm: [{ long: { recursive: null, force: null }, short: { r: null, f: null, R: null } },
       { min: 1, max: 16, kinds: ["path"] }],
  rmdir: [{ long: {}, short: { p: null } }, { min: 1, max: 16, kinds: ["path"] }],
  mv: [{ long: { force: null, "no-clobber": null }, short: { f: null, i: null, n: null } },
       { min: 2, max: 16, kinds: ["path"] }],
  cp: [{ long: { recursive: null, force: null, "no-clobber": null },
         short: { r: null, R: null, f: null, i: null, n: null } },
       { min: 2, max: 16, kinds: ["path"] }],
  ln: [{ long: { symbolic: null, force: null }, short: { s: null, f: null } },
       { min: 1, max: 4, kinds: ["path"] }],
  chmod: [{ long: { recursive: null }, short: { R: null } },
          { min: 2, max: 16, kinds: ["name", "path"] }],
  chown: [{ long: { recursive: null }, short: { R: null } },
          { min: 2, max: 16, kinds: ["name", "path"] }],
  kill: [{ long: {}, short: { s: "name" }, numericShort: true },
         { min: 1, max: 8, kinds: ["name"] }],
  sudo: [{ long: { user: "name" }, short: { u: "name" } },
         { min: 1, max: 16, kinds: ["name", "text"] }],
  shred: [{ long: { remove: null, force: null }, short: { u: null, f: null, z: null } },
          { min: 1, max: 16, kinds: ["path"] }],
  truncate: [{ long: { size: "name" }, short: { s: "name" } },
             { min: 1, max: 16, kinds: ["path"] }],
  unlink: [{ long: {}, short: {} }, { min: 1, max: 4, kinds: ["path"] }],
};
function deriveFromArgv(argv, derivation) {
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > 32
      || argv.some((a) => typeof a !== "string" || a.length === 0 || a.length > 512))
    return { error: "argv-must-be-nonempty-string-array" };
  const [cmd, ...args] = argv;
  // argv[0] は許可表の素の名前のみ。パス・別名・環境変数代入・スクリプトは不可
  if (!/^[a-z][a-z0-9_-]*$/.test(cmd))
    return { error: "argv0-not-plain-allowlisted-name" };
  for (const a of args) {
    if (/[;&|`$<>\n\r\0]/.test(a) || a.includes("$(") || a.includes("${"))
      return { error: "shell-metacharacter-or-expansion-in-argv" };
    if (/['"]/.test(a)) return { error: "quote-in-argv-rejected" };
    if (a.startsWith("~")) return { error: "tilde-expansion-rejected" };
    if (/[*?\[\]{}]/.test(a)) return { error: "glob-expansion-rejected" };
  }
  derivation.push(`argv0:${cmd}`, `argc:${args.length}`);
  if (DB_CLIENTS.has(cmd)) return { error: "database-client-forbidden" };
  if (INTERPRETERS.has(cmd)) {
    if (args.length === 1 && args[0] === "--version" && (cmd === "node" || cmd === "python3")) {
      derivation.push("interpreter-version-only");
      return { kind: "local-read-command", p0: false, destructive: false };
    }
    return { error: "interpreter-inline-or-script-forbidden" };
  }
  if (cmd === "git") {
    const sub = args[0];
    if (sub in GIT_READ_SPECS) {
      const [spec, pk] = GIT_READ_SPECS[sub];
      const parsed = parseArgvArgs(args.slice(1), spec, pk);
      if (parsed.error) return parsed;
      derivation.push(`git-read-subcommand:${sub}`, "git-flags-allowlisted");
      if (parsed.risks.length) {
        derivation.push(`argv-path-risk:${parsed.risks[0]}`);
        return { kind: "p0-command", p0: true, destructive: false };
      }
      return { kind: "local-read-command", p0: false, destructive: false };
    }
    if (sub in GIT_MUTATE_SPECS) {
      const [spec, pk] = GIT_MUTATE_SPECS[sub];
      const parsed = parseArgvArgs(args.slice(1), spec, pk);
      if (parsed.error) return parsed;
      derivation.push(`git-mutate-subcommand:${sub}`);
      if (parsed.flags.some((f) => ["force", "f", "force-with-lease", "hard"].includes(f.name)))
        derivation.push("git-force-flag-present");
      return { kind: "p0-command", p0: true,
        destructive: sub === "reset" || sub === "clean" };
    }
    return { error: "git-subcommand-not-allowlisted" };
  }
  if (["npm", "yarn", "pnpm"].includes(cmd)) {
    const sub = args[0];
    if (sub === "publish") {
      const parsed = parseArgvArgs(args.slice(1), {
        long: { tag: "name", access: "name", "dry-run": null }, short: {},
      }, { min: 0, max: 0, kinds: [] });
      if (parsed.error) return parsed;
      derivation.push("package-publish");
      return { kind: "p0-command", p0: true, destructive: false };
    }
    if (["test", "build", "run"].includes(sub)) {
      const parsed = parseArgvArgs(args.slice(1), {
        long: { silent: null }, short: { s: null },
      }, { min: sub === "run" ? 1 : 0, max: 4, kinds: ["name"] });
      if (parsed.error) return parsed;
      derivation.push("local-execution-isolation-unverifiable");
      return { kind: "local-execute", p0: true, destructive: false };
    }
    return { error: "package-manager-subcommand-not-allowlisted" };
  }
  if (cmd === "make") {
    const parsed = parseArgvArgs(args, {
      long: { directory: "path", jobs: "int" }, short: { C: "path", j: "int" },
    }, { min: 0, max: 8, kinds: ["name"] });
    if (parsed.error) return parsed;
    derivation.push("local-execution-isolation-unverifiable");
    return { kind: "local-execute", p0: true, destructive: false };
  }
  if (cmd === "cargo" || cmd === "go") {
    const subs = cmd === "cargo" ? ["build", "test", "check", "run", "clippy"]
      : ["build", "test", "run", "vet"];
    if (!subs.includes(args[0])) return { error: "build-subcommand-not-allowlisted" };
    const parsed = parseArgvArgs(args.slice(1), {
      long: { release: null, locked: null, package: "name", output: "path" },
      short: { p: "name", o: "path" },
    }, { min: 0, max: 8, kinds: ["name"] });
    if (parsed.error) return parsed;
    derivation.push("local-execution-isolation-unverifiable");
    return { kind: "local-execute", p0: true, destructive: false };
  }
  if (cmd === "curl" || cmd === "wget") {
    const parsed = cmd === "curl"
      ? parseArgvArgs(args, {
          long: { head: null, silent: null, fail: null, "max-time": "int",
            output: "path", header: "text", data: "text", request: "name" },
          short: { I: null, s: null, f: null, o: "path", H: "text",
            d: "text", X: "name" },
        }, { min: 1, max: 4, kinds: ["url"] })
      : parseArgvArgs(args, {
          long: { "output-document": "path", quiet: null },
          short: { O: "path", q: null },
        }, { min: 1, max: 4, kinds: ["url"] });
    if (parsed.error) return parsed;
    derivation.push("external-fetch-command");
    return { kind: "p0-command", p0: true, destructive: false, externalCommand: true };
  }
  if (P0_COMMANDS.has(cmd)) {
    if (cmd in P0_SPECS) {
      const [spec, pk] = P0_SPECS[cmd];
      const parsed = parseArgvArgs(args, spec, pk);
      if (parsed.error) return parsed;
    } else if (args.some((a) => a.startsWith("-") && a.length > 1)) {
      // 仕様未掲載のP0コマンド (dd/mkfs/ssh等) はフラグを一切受け付けない。
      // key=value 形式の位置引数も値部分を pathRisk 検査する。
      return { error: "flag-not-allowlisted:p0-command-without-spec" };
    } else {
      for (const a of args) {
        const eq = a.indexOf("=");
        if (eq > 0 && pathRisk(a.slice(eq + 1)))
          derivation.push("p0-positional-value-path-risk");
      }
    }
    derivation.push(`p0-command:${cmd}`);
    return { kind: "p0-command", p0: true,
      destructive: ["rm", "rmdir", "shred", "unlink", "dd", "mkfs", "truncate"].includes(cmd) };
  }
  if (SAFE_READ.has(cmd)) return deriveSafeRead(cmd, args, derivation);
  derivation.push("argv0-not-in-deterministic-table");
  return { error: "unknown-command-rejected" };
}
function deriveFromDiff(diff, derivation) {
  const paths = [...diff.matchAll(/^\+\+\+\s+b\/(.+)$/gm)].map((m) => m[1].trim());
  if (!paths.length) { derivation.push("diff-has-no-target-paths"); return { error: "diff-target-unknown-rejected" }; }
  derivation.push(`diff-paths:${paths.length}`);
  if (paths.some((p) => SENSITIVE_PATH.test(p) || SENSITIVE_NAME.test(p) || PROD_MARKER.test(p))) {
    derivation.push("diff-touches-sensitive-or-prod-path");
    return { kind: "p0-write", p0: true, destructive: false };
  }
  derivation.push("diff-paths-inside-workspace");
  return { kind: "local-write", p0: false, destructive: false };
}

// 呼び出し側申告フィールドは一切受け付けない (F-4)。
const ALLOWED_FIELDS = new Set(["argv", "command", "diff", "destination", "method",
  "payload", "structuredPayload", "headers", "filename", "amountYen", "currency",
  "payee", "path", "approval", "approvalId"]);
// 高: CORE署名承認との単一フォーマット (rehearsal2 / v21 s3 approval-signature
// と同一ペイロード)。門番内部承認もこの形式でのみ発行・検証する。
const CORE_PAYLOAD_TYPE = "origin-sola-approval/v1";
const CORE_OPERATION_TYPES = new Set(["production-publish", "production-rollback",
  "billing", "permission-change", "external-send", "model-inference", "data-delete",
  "allowlist-host-expansion", "credential-change", "merge-outside-conditional-approval",
  "self-update-adoption", "model-route-switch", "ledger-lease-transfer",
  "external-connection", "software-update", "data-change"]);
function coreOperationType(derived, operation) {
  if (derived.kind === "billing") return "billing";
  if (derived.kind === "external-send") return "external-send";
  if (derived.kind === "external-fetch") return "external-connection";
  if (derived.destructive) return "data-delete";
  const argv = Array.isArray(operation?.argv) ? operation.argv : [];
  if (argv[0] === "git" && argv[1] === "merge") return "merge-outside-conditional-approval";
  if (argv[0] === "git" && argv[1] === "push") return "production-publish";
  if (argv[0] === "npm" && argv[1] === "publish") return "production-publish";
  return "data-change";
}
const SELF_REPORT_FIELDS = new Set(["kind", "destructive", "external", "reversible",
  "approved", "via", "allowHosts", "actor", "approver", "connectorWriteGranted",
  "outsideWorkspace", "touchesSafetyRule", "containsPersonalData", "dataClass", "costUsd"]);

export function createGatekeeper(config = {}) {
  const {
    clock = () => Date.now(),
    logKey, identityKey,
    allowlist, allowlistPublicKey, minAllowlistVersion = 1,
    identities = [],
    thresholds = {},
    approvalTtlMs = 10 * 60 * 1000,
    // 重大1: 永続化。dbPath 省略時は :memory: (隔離テスト用。再起動耐性なし)
    dbPath = null, externalPin = null, requireExternalPin = false,
    pinSigningKey = null, pinPublicKey = null,
    // 高指摘修正: 空DB差し替えバイパス対策。requireExternalPin=true なら
    // ログが空でも externalPin 必須。初回ブートストラップだけは明示フラグ
    // allowBootstrapEmptyDb + 記録 (bootstrapRecord) で許可し、ログに残す。
    allowBootstrapEmptyDb = false, bootstrapRecord = null,
    // 高: 構造化送信スキーマ (信頼側設定。送れるフィールドと値形式の許可リスト)
    // 追加: スキーマ自体へ署名・版管理を要求する (未署名スキーマは起動拒否)。
    egressSchema = null, egressSchemaPublicKey = null, minEgressSchemaVersion = 1,
    // 高: CORE承認。audience は実行系 (ORIGIN/SOLA)。署名鍵は門番プロセス内のみ
    audience = "ORIGIN", approvalSigningKey = null, approvalPublicKey = null,
  } = config;
  if (!["ORIGIN", "SOLA"].includes(audience)) throw new TypeError("audience-invalid");
  if (!approvalSigningKey || !approvalPublicKey)
    throw new TypeError("core-approval-keys-required-trusted-config");
  // 構造化スキーマの検証 (信頼側設定の誤りを起動時に弾く)
  const schemaFields = new Map();
  if (egressSchema !== null) {
    if (!egressSchema || typeof egressSchema !== "object"
        || !egressSchema.fields || typeof egressSchema.fields !== "object")
      throw new TypeError("egress-schema-invalid");
    // 追加: スキーマ署名・版管理。版・必須項目・フィールド定義・変更履歴を
    // canon 化して Ed25519 署名を検証する。未署名・旧版・改竄は起動拒否。
    if (!Number.isInteger(egressSchema.version) || !Array.isArray(egressSchema.history)
        || !egressSchema.history.length || !isStr(egressSchema.signature)
        || !egressSchemaPublicKey)
      throw new TypeError("signed-egress-schema-required");
    if (egressSchema.version < minEgressSchemaVersion)
      throw new TypeError("egress-schema-version-too-old");
    const schemaBody = canon(["egress-schema", egressSchema.version,
      [...(egressSchema.required ?? [])].sort(), egressSchema.fields,
      egressSchema.history]);
    let schemaSigOk = false;
    try {
      schemaSigOk = cryptoVerify(null, Buffer.from(schemaBody), egressSchemaPublicKey,
        Buffer.from(egressSchema.signature, "base64"));
    } catch { schemaSigOk = false; }
    if (!schemaSigOk) throw new TypeError("egress-schema-signature-invalid");
    for (const [name, spec] of Object.entries(egressSchema.fields)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name)) throw new TypeError("egress-schema-field-name-invalid");
      if (!["enum", "pattern", "integer", "boolean"].includes(spec?.type))
        throw new TypeError("egress-schema-field-type-invalid");
      const compiled = { ...spec };
      if (spec.type === "enum" && (!Array.isArray(spec.values) || !spec.values.length
          || spec.values.some((v) => typeof v !== "string" || v.length > 64)))
        throw new TypeError("egress-schema-enum-invalid");
      if (spec.type === "pattern") {
        try { compiled.re = new RegExp(spec.pattern); }
        catch { throw new TypeError("egress-schema-pattern-invalid"); }
      }
      schemaFields.set(name, compiled);
    }
  }
  const schemaRequired = Array.isArray(egressSchema?.required) ? egressSchema.required : [];
  if (!isStr(logKey) || logKey.length < 16) throw new TypeError("logKey-required-trusted-config");
  if (!isStr(identityKey) || identityKey.length < 16) throw new TypeError("identityKey-required-trusted-config");
  // F-2: 宛先許可リストは版管理+変更履歴+署名つき。署名検証に失敗したら起動しない。
  if (!allowlist || !Number.isInteger(allowlist.version) || !Array.isArray(allowlist.origins)
      || !Array.isArray(allowlist.history) || !isStr(allowlist.signature) || !allowlistPublicKey)
    throw new TypeError("signed-allowlist-required");
  if (allowlist.version < minAllowlistVersion) throw new TypeError("allowlist-version-too-old");
  const allowlistBody = canon([allowlist.version, [...allowlist.origins].sort(), allowlist.history]);
  let sigOk = false;
  try {
    sigOk = cryptoVerify(null, Buffer.from(allowlistBody), allowlistPublicKey,
      Buffer.from(allowlist.signature, "base64"));
  } catch { sigOk = false; }
  if (!sigOk) throw new TypeError("allowlist-signature-invalid");
  const allowedOrigins = new Set(allowlist.origins.map((o) => new URL(o).origin));
  const registry = new Map();
  for (const idn of identities) {
    if (!isStr(idn?.id) || !["executor", "approver", "admin"].includes(idn?.role))
      throw new TypeError("identity-registry-invalid");
    if (registry.has(idn.id)) throw new TypeError("identity-registry-duplicate");
    // personId: 同一人物が実行者IDと承認者IDを両方持っても自己承認できない
    registry.set(idn.id, { role: idn.role, personId: isStr(idn.personId) ? idn.personId : idn.id });
  }
  const aggregateWindowMs = thresholds.aggregateWindowMs ?? 24 * 3600 * 1000;
  const aggregateLimitYen = thresholds.aggregateLimitYen ?? 10000;
  const singleApprovalYen = thresholds.singleApprovalYen ?? 10000;

  // --- 重大1: 永続化と排他制御 (node:sqlite / WAL / synchronous=FULL) ---
  // 承認消費・金額台帳・HMAC連鎖ログ・承認待ち・送信記録を同一DBに置き、
  // 判定から実行までを BEGIN IMMEDIATE トランザクションで直列化する。
  // 承認hashには一意制約を付け、消費は条件付きUPDATEの変更件数で判定する
  // (競合しても単回のみ)。再起動時は連鎖を再検証し、外部ピン (件数・head・
  // 署名) と整合しなければ起動を拒否する。
  const db = new DatabaseSync(dbPath ?? ":memory:");
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;"
    + " PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS log_entries(
      seq INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, type TEXT NOT NULL,
      actor_id TEXT, action_hash TEXT, reasons_json TEXT NOT NULL,
      clock_regressed INTEGER NOT NULL, prev TEXT NOT NULL, mac TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pending(
      action_hash TEXT PRIMARY KEY, executor_id TEXT NOT NULL,
      executor_person_id TEXT NOT NULL, kind TEXT NOT NULL,
      operation_type TEXT NOT NULL, derivation_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS approvals(
      approval_id TEXT PRIMARY KEY,
      approval_hash TEXT NOT NULL UNIQUE,
      action_hash TEXT NOT NULL, operation_type TEXT NOT NULL,
      approver_id TEXT NOT NULL, approver_person_id TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0,
      record_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS billing_ledger(
      id INTEGER PRIMARY KEY AUTOINCREMENT, payee TEXT NOT NULL,
      amount_yen INTEGER NOT NULL, at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pending_history(
      id INTEGER PRIMARY KEY AUTOINCREMENT, action_hash TEXT NOT NULL,
      executor_id TEXT NOT NULL, executor_person_id TEXT NOT NULL,
      event TEXT NOT NULL, at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS identity_state(
      identity_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS issued_tokens(
      jti TEXT PRIMARY KEY, identity_id TEXT NOT NULL,
      epoch INTEGER NOT NULL, issued_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revoked_tokens(
      jti TEXT PRIMARY KEY, identity_id TEXT,
      at_ms INTEGER NOT NULL, reason TEXT NOT NULL,
      identity_source TEXT NOT NULL DEFAULT 'unresolved');
    CREATE TABLE IF NOT EXISTS sent_records(
      id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL,
      payload_digest TEXT NOT NULL, at_ms INTEGER NOT NULL, transport TEXT NOT NULL);
  `);
  if (dbPath) for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"])
    if (existsSync(f)) { try { chmodSync(f, 0o600); } catch { /* 権限設定失敗は限界として記録 */ } }
  let txDepth = 0;
  function withTx(fn) {
    if (txDepth > 0) return fn();
    db.exec("BEGIN IMMEDIATE");
    txDepth++;
    try { const r = fn(); db.exec("COMMIT"); txDepth--; return r; }
    catch (e) { txDepth--; try { db.exec("ROLLBACK"); } catch { /* already closed */ } throw e; }
  }
  // M-2移行: rehearsal5以前のDBは revoked_tokens.identity_id が NOT NULL で
  // 失効時に "unknown" を固定保存していた。NULL可+identity_source列へ
  // 作り替え、旧 "unknown" は未解決 (NULL / legacy-unresolved) へ正規化する。
  // 身分IDが文字どおり "unknown" の発行記録は issued_tokens 結合で区別する
  // (旧DBには発行記録がないため、その場合も未解決として扱う限界が残る)。
  {
    const cols = db.prepare("PRAGMA table_info(revoked_tokens)").all();
    const idCol = cols.find((c) => c.name === "identity_id");
    const hasSource = cols.some((c) => c.name === "identity_source");
    if ((idCol && idCol.notnull === 1) || !hasSource) {
      withTx(() => db.exec(`
        CREATE TABLE revoked_tokens_new(
          jti TEXT PRIMARY KEY, identity_id TEXT,
          at_ms INTEGER NOT NULL, reason TEXT NOT NULL,
          identity_source TEXT NOT NULL DEFAULT 'unresolved');
        INSERT INTO revoked_tokens_new(jti,identity_id,at_ms,reason,identity_source)
          SELECT jti,
            CASE WHEN identity_id='unknown' THEN NULL ELSE identity_id END,
            at_ms, reason,
            CASE WHEN identity_id='unknown' THEN 'legacy-unresolved'
                 ELSE 'legacy' END
          FROM revoked_tokens;
        DROP TABLE revoked_tokens;
        ALTER TABLE revoked_tokens_new RENAME TO revoked_tokens;`));
    }
  }
  const rowToEntry = (r) => ({ seq: r.seq, atMs: r.at_ms, type: r.type,
    actorId: r.actor_id, actionHash: r.action_hash,
    reasons: JSON.parse(r.reasons_json), clockRegressed: !!r.clock_regressed,
    prev: r.prev, mac: r.mac });
  const readLog = () => db.prepare("SELECT * FROM log_entries ORDER BY seq").all().map(rowToEntry);
  function appendLog(type, actorId, actionHash, reasons) {
    return withTx(() => {
      const last = db.prepare("SELECT seq, at_ms, mac FROM log_entries ORDER BY seq DESC LIMIT 1").get();
      const lastAtMs = last ? last.at_ms : 0;
      const rawNow = clock();
      const atMs = Number.isFinite(rawNow) ? Math.max(rawNow, lastAtMs) : lastAtMs;
      const clockRegressed = Number.isFinite(rawNow) && rawNow < lastAtMs;
      const entry = { seq: (last ? last.seq : 0) + 1, atMs, type,
        actorId: actorId ?? null, actionHash: actionHash ?? null,
        reasons: [...reasons], clockRegressed, prev: last ? last.mac : "genesis" };
      entry.mac = hmac(logKey, canon([entry.seq, entry.atMs, entry.type, entry.actorId,
        entry.actionHash, entry.reasons, entry.clockRegressed, entry.prev]));
      db.prepare(`INSERT INTO log_entries(seq,at_ms,type,actor_id,action_hash,
        reasons_json,clock_regressed,prev,mac) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(entry.seq, entry.atMs, entry.type, entry.actorId, entry.actionHash,
          JSON.stringify(entry.reasons), entry.clockRegressed ? 1 : 0, entry.prev, entry.mac);
      return entry;
    });
  }
  function pinBody(count, head) { return canon(["pin", count, head]); }
  function exportPin() {
    const last = db.prepare("SELECT seq, mac FROM log_entries ORDER BY seq DESC LIMIT 1").get();
    const pin = { count: last ? last.seq : 0, head: last ? last.mac : "genesis" };
    if (pinSigningKey)
      pin.signature = cryptoSign(null, Buffer.from(pinBody(pin.count, pin.head)),
        pinSigningKey).toString("base64");
    else pin.pinMac = hmac(logKey, pinBody(pin.count, pin.head));
    return Object.freeze(pin);
  }
  function pinAuthentic(pin) {
    if (!pin || !Number.isInteger(pin.count) || pin.count < 0 || !isStr(pin.head)) return false;
    if (pinPublicKey) {
      if (!isStr(pin.signature)) return false;
      try {
        return cryptoVerify(null, Buffer.from(pinBody(pin.count, pin.head)),
          pinPublicKey, Buffer.from(pin.signature, "base64"));
      } catch { return false; }
    }
    return isStr(pin.pinMac) && safeEq(pin.pinMac, hmac(logKey, pinBody(pin.count, pin.head)));
  }
  function verifyLog(entries, pin) {
    if (!Array.isArray(entries) || !pinAuthentic(pin))
      return { ok: false, judgeable: false, reasons: ["external-pin-required-or-invalid"] };
    let prev = "genesis", prevAt = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || e.seq !== i + 1) return { ok: false, judgeable: false, reasons: ["log-order-or-seq-broken"], at: i + 1 };
      if (e.prev !== prev) return { ok: false, judgeable: false, reasons: ["log-chain-broken"], at: e.seq };
      if (!(e.atMs >= prevAt)) return { ok: false, judgeable: false, reasons: ["log-time-not-monotonic"], at: e.seq };
      const mac = hmac(logKey, canon([e.seq, e.atMs, e.type, e.actorId, e.actionHash,
        e.reasons, e.clockRegressed, e.prev]));
      if (mac !== e.mac) return { ok: false, judgeable: false, reasons: ["log-entry-tampered"], at: e.seq };
      prev = e.mac; prevAt = e.atMs;
    }
    if (entries.length !== pin.count)
      return { ok: false, judgeable: false, reasons: ["log-count-mismatch-vs-pin"],
        count: entries.length, pinCount: pin.count };
    if (prev !== pin.head) return { ok: false, judgeable: false, reasons: ["log-head-mismatch-vs-pin"] };
    return { ok: true, judgeable: true, entries: entries.length };
  }
  // 起動時検証: 既存ログの連鎖再計算 + 外部ピン整合。不整合なら起動拒否。
  // L-1: ブートストラップを実際に許可したかどうかを didBootstrap に明示し、
  // 後段のログ記録はこのフラグだけで判定する (条件の再導出に依存しない)。
  let didBootstrap = false;
  {
    const entries = readLog();
    let prev = "genesis", prevAt = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const mac = hmac(logKey, canon([e.seq, e.atMs, e.type, e.actorId, e.actionHash,
        e.reasons, e.clockRegressed, e.prev]));
      if (e.seq !== i + 1 || e.prev !== prev || e.atMs < prevAt || mac !== e.mac) {
        db.close();
        throw new TypeError("startup-refused:log-chain-invalid");
      }
      prev = e.mac; prevAt = e.atMs;
    }
    if (externalPin !== null) {
      const v = verifyLog(entries, externalPin);
      if (!v.ok) { db.close(); throw new TypeError(`startup-refused:external-pin-mismatch:${v.reasons[0]}`); }
    } else if (requireExternalPin) {
      // 高指摘修正: entries.length===0 でもピンを要求する。DB削除→空DB
      // 再起動で承認消費・台帳・ログを初期化する迂回を塞ぐ。初回だけは
      // 明示ブートストラップ (フラグ+記録) で許可し、後段でログに残す。
      const bootstrapOk = allowBootstrapEmptyDb === true && entries.length === 0
        && bootstrapRecord && typeof bootstrapRecord === "object"
        && isStr(bootstrapRecord.reasonCode)
        && /^[a-z0-9-]{1,64}$/.test(bootstrapRecord.reasonCode)
        && isStr(bootstrapRecord.operatorId);
      if (!bootstrapOk) {
        db.close();
        throw new TypeError(entries.length === 0
          ? "startup-refused:external-pin-required-empty-db"
          : "startup-refused:external-pin-required");
      }
      didBootstrap = true;
    }
  }
  if (didBootstrap) {
    // ブートストラップの記録。空DBであること自体を連鎖ログの先頭に刻み、
    // 次回以降はこの記録を含むピンの提示が必須になる。didBootstrap は
    // 上の検証で bootstrapOk を通過した場合にのみ true になる。
    appendLog("bootstrap-empty-db", bootstrapRecord.operatorId, null,
      ["empty-db-bootstrap", `reason:${bootstrapRecord.reasonCode}`]);
  }
  // 低: JSONパース失敗等の異常系は固定理由コードでログに残す (無言破棄しない)
  function noteAnomaly(code) {
    const safe = /^[a-z0-9-]{1,64}$/.test(code ?? "") ? code : "ipc-anomaly-unknown";
    return withTx(() => appendLog("ipc-anomaly", null, null, [safe]));
  }

  // --- F-2: 主体は認証済み識別子 (HMAC能力トークン)。文字列自己申告は不可 ---
  const epochOf = (id) => {
    db.prepare("INSERT OR IGNORE INTO identity_state(identity_id, epoch) VALUES(?,1)").run(id);
    return db.prepare("SELECT epoch FROM identity_state WHERE identity_id=?").get(id).epoch;
  };
  function issueIdentityToken(id, ttlMs = 3600 * 1000) {
    const reg = registry.get(id);
    if (!reg) return { ok: false, reasons: ["identity-not-registered"] };
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 24 * 3600 * 1000)
      return { ok: false, reasons: ["identity-token-ttl-out-of-range"] };
    const role = reg.role;
    const now = clock();
    if (!Number.isFinite(now)) return { ok: false, reasons: ["clock-invalid"] };
    const body = { id, role, personId: reg.personId, exp: now + ttlMs,
      jti: randomBytes(12).toString("hex"), epoch: epochOf(id) };
    // M-2: 発行記録を永続化し、失効時に jti から発行先を引けるようにする。
    // 記録に失敗したらトークン自体を返さない (監査不能な発行を作らない)。
    withTx(() => db.prepare(`INSERT INTO issued_tokens
      (jti,identity_id,epoch,issued_at_ms,expires_at_ms) VALUES(?,?,?,?,?)`)
      .run(body.jti, id, body.epoch, now, body.exp));
    const encoded = Buffer.from(canon(body)).toString("base64url");
    return { ok: true, token: `${encoded}.${hmac(identityKey, encoded)}`,
      jti: body.jti, epoch: body.epoch, expiresAtMs: body.exp };
  }
  // 追加: 個別失効 (jti) と一括ローテーション (epoch 更新で既発行を全失効)。
  // どちらも永続化され、再起動後も失効状態が残る。
  // M-2: identity_id "unknown" 固定を廃止。解決順序は
  // (1) issued_tokens の発行記録 (正本) (2) 任意引数 identityId
  // (登録済みの場合のみ) (3) 未解決は NULL + identity_source='unresolved'
  // で明示する。発行記録と引数が食い違う場合は失効自体は止めず
  // (漏洩トークンを生かさない)、発行記録を正として不一致をログと
  // 戻り値に残す。再失効時は既存行の未解決 identity を後から補える。
  function revokeIdentityToken(jti, reasonCode = "revoked-by-admin", identityId = undefined) {
    if (reasonCode !== null && typeof reasonCode === "object") {
      identityId = reasonCode.identityId;
      reasonCode = reasonCode.reasonCode ?? "revoked-by-admin";
    }
    if (reasonCode === undefined) reasonCode = "revoked-by-admin";
    if (!isStr(jti) || !/^[a-z0-9-]{1,64}$/.test(reasonCode)
        || (identityId !== undefined && !isStr(identityId)))
      return { ok: false, reasons: ["revoke-argument-invalid"] };
    return withTx(() => {
      const issuedRow = db.prepare(
        "SELECT identity_id FROM issued_tokens WHERE jti=?").get(jti);
      const suppliedRegistered = identityId !== undefined && registry.has(identityId);
      const resolvedIdentityId = issuedRow ? issuedRow.identity_id
        : (suppliedRegistered ? identityId : null);
      const identitySource = issuedRow ? "issued-tokens"
        : (suppliedRegistered ? "admin-supplied" : "unresolved");
      const identityMismatch = !!issuedRow && identityId !== undefined
        && identityId !== issuedRow.identity_id;
      const ins = db.prepare(`INSERT OR IGNORE INTO revoked_tokens
        (jti,identity_id,at_ms,reason,identity_source) VALUES(?,?,?,?,?)`)
        .run(jti, resolvedIdentityId, clock(), reasonCode, identitySource);
      const newlyRevoked = Number(ins.changes) === 1;
      if (!newlyRevoked && resolvedIdentityId !== null) {
        // 既存行が未解決なら、後から分かった発行先で補完する (監査改善)。
        db.prepare(`UPDATE revoked_tokens SET identity_id=?, identity_source=?
          WHERE jti=? AND identity_id IS NULL`)
          .run(resolvedIdentityId, identitySource, jti);
      }
      const finalRow = db.prepare(
        "SELECT identity_id, identity_source FROM revoked_tokens WHERE jti=?").get(jti);
      appendLog("identity-token-revoked", finalRow.identity_id, null,
        [`jti-hash:${sha256(jti).slice(0, 16)}`, `reason:${reasonCode}`,
         `identity:${finalRow.identity_id ?? "unresolved"}`,
         `identity-source:${finalRow.identity_source}`,
         ...(identityMismatch ? ["identity-mismatch-supplied"] : [])]);
      return { ok: true, newlyRevoked,
        identityId: finalRow.identity_id, identitySource: finalRow.identity_source,
        ...(identityMismatch ? { identityMismatch: true } : {}) };
    });
  }
  // M-2事後監査: 失効記録を issued_tokens と結合して引く。生 jti は返さず
  // ログと突き合わせられる jti-hash のみ返す。
  function inspectRevokedToken(jti) {
    if (!isStr(jti)) return { ok: false, reasons: ["revoke-argument-invalid"] };
    const row = db.prepare(`SELECT r.identity_id, r.identity_source, r.at_ms,
        r.reason, i.identity_id AS issued_identity_id, i.epoch,
        i.issued_at_ms, i.expires_at_ms
      FROM revoked_tokens r LEFT JOIN issued_tokens i ON i.jti = r.jti
      WHERE r.jti = ?`).get(jti);
    if (!row) return { ok: true, found: false, identityId: null };
    return { ok: true, found: true,
      jtiHash: sha256(jti).slice(0, 16),
      identityId: row.identity_id, identitySource: row.identity_source,
      issuedIdentityId: row.issued_identity_id ?? null,
      epoch: row.epoch ?? null,
      issuedAtMs: row.issued_at_ms ?? null,
      expiresAtMs: row.expires_at_ms ?? null,
      revokedAtMs: row.at_ms, reason: row.reason };
  }
  function rotateIdentity(id) {
    if (!registry.has(id)) return { ok: false, reasons: ["identity-not-registered"] };
    return withTx(() => {
      const next = epochOf(id) + 1;
      db.prepare("UPDATE identity_state SET epoch=? WHERE identity_id=?").run(next, id);
      appendLog("identity-rotated", null, null, [`identity:${id}`, `epoch:${next}`]);
      return { ok: true, identityId: id, epoch: next };
    });
  }
  function authenticate(token, requiredRole) {
    if (!isStr(token) || !token.includes(".")) return null;
    const [encoded, sig] = token.split(".");
    if (!safeEq(sig, hmac(identityKey, encoded))) return null;
    let body;
    try { body = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); }
    catch { return null; }
    const now = clock();
    if (!Number.isFinite(now) || !Number.isFinite(body.exp) || now >= body.exp) return null;
    const reg = registry.get(body.id);
    if (!reg || reg.role !== body.role || reg.personId !== body.personId) return null;
    if (requiredRole && body.role !== requiredRole) return null;
    // 失効・ローテーション: jti 失効リストと epoch 一致を必須にする。
    // jti/epoch のない旧形式トークンは拒否する。
    if (!isStr(body.jti) || !Number.isInteger(body.epoch)) return null;
    if (db.prepare("SELECT jti FROM revoked_tokens WHERE jti=?").get(body.jti)) return null;
    if (epochOf(body.id) !== body.epoch) return null;
    return body;
  }

  // pending / approvals / billing / sent は上記DBテーブルが正本 (メモリ内状態なし)

  function derive(operation) {
    const derivation = [];
    const reasons = [];
    for (const key of Object.keys(operation)) {
      if (SELF_REPORT_FIELDS.has(key)) reasons.push(`self-report-field-rejected:${key}`);
      else if (!ALLOWED_FIELDS.has(key)) reasons.push(`unknown-field-rejected:${key}`);
    }
    if (reasons.length) return { error: reasons, derivation };
    const has = (k) => operation[k] !== undefined;
    if (has("command"))
      return { error: ["command-string-forbidden-use-argv"], derivation };
    if (has("approvalId") && !has("approval"))
      return { error: ["legacy-approval-format-rejected"], derivation };
    if (!has("argv") && !has("diff") && !has("destination") && !has("amountYen") && !has("path"))
      return { error: ["no-effect-identified-rejected"], derivation };
    let kind = "local", p0 = false, destructive = false, external = false;

    if (has("destination")) {
      external = true;
      if (!isStr(operation.destination)) return { error: ["destination-not-string"], derivation };
      let u;
      try { u = new URL(operation.destination); }
      catch { return { error: ["destination-not-url"], derivation }; }
      if (u.protocol !== "https:") reasons.push("https-only");
      if (u.username || u.password) reasons.push("url-userinfo-forbidden");
      if (!allowedOrigins.has(u.origin)) reasons.push("origin-not-in-signed-allowlist");
      else derivation.push(`origin-in-signed-allowlist:v${allowlist.version}`);
      const method = operation.method ?? "POST";
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method))
        reasons.push("method-not-allowed");
      derivation.push(`destination-origin:${u.origin}`, `method:${method}`);
      if (has("payload") && has("structuredPayload"))
        reasons.push("ambiguous-egress-payload");
      if (operation.headers !== undefined) {
        // ヘッダも許可リスト方式 (名前と値形式)。自由ヘッダは送れない
        const HEADER_ALLOW = { "content-type": /^application\/json$/,
          "x-request-id": /^[A-Za-z0-9-]{1,64}$/ };
        if (!operation.headers || typeof operation.headers !== "object"
            || Array.isArray(operation.headers)
            || Object.getPrototypeOf(operation.headers) !== Object.prototype)
          reasons.push("headers-not-plain-object");
        else for (const [k, v] of Object.entries(operation.headers)) {
          const re = HEADER_ALLOW[k.toLowerCase()];
          if (!re || typeof v !== "string" || !re.test(v))
            reasons.push(`header-not-allowlisted:${k.toLowerCase()}`);
        }
      }
      if (operation.filename !== undefined
          && (typeof operation.filename !== "string"
            || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(operation.filename)))
        reasons.push("filename-format-not-allowlisted");
      if (has("structuredPayload")) {
        // 高: 既定経路は構造化スキーマ許可リスト。自由文走査に依存しない
        kind = "external-send";
        const sp = operation.structuredPayload;
        if (!schemaFields.size) reasons.push("structured-egress-schema-not-configured");
        else if (!sp || typeof sp !== "object" || Array.isArray(sp)
            || Object.getPrototypeOf(sp) !== Object.prototype)
          reasons.push("structured-payload-not-plain-object");
        else {
          for (const k of schemaRequired)
            if (!(k in sp)) reasons.push(`structured-field-required:${k}`);
          for (const [k, v] of Object.entries(sp)) {
            const spec = schemaFields.get(k);
            if (!spec) { reasons.push(`structured-field-not-allowlisted:${k}`); continue; }
            if (spec.type === "enum" && !spec.values.includes(v))
              reasons.push(`structured-value-not-in-enum:${k}`);
            else if (spec.type === "pattern"
                && (typeof v !== "string" || v.length > (spec.maxLength ?? 64) || !spec.re.test(v)))
              reasons.push(`structured-value-pattern-mismatch:${k}`);
            else if (spec.type === "integer"
                && (!Number.isInteger(v) || v < (spec.min ?? 0) || v > (spec.max ?? 1e9)))
              reasons.push(`structured-value-integer-out-of-range:${k}`);
            else if (spec.type === "boolean" && typeof v !== "boolean")
              reasons.push(`structured-value-not-boolean:${k}`);
          }
          if (!reasons.length)
            derivation.push("structured-egress-schema-allowlisted", "data-class:L1-structured");
        }
        if (method === "DELETE") { p0 = true; derivation.push("external-delete-requires-approval"); }
      } else if (has("payload")) {
        // 自由文経路: L3既定拒否。人間承認 (束縛つき) なしでは実行しない
        kind = "external-send"; p0 = true;
        derivation.push("free-text-egress-l3-default-deny", "human-approval-required");
      } else {
        kind = method === "GET" ? "external-fetch" : "external-send";
        p0 = true;
        derivation.push("external-without-structured-payload-requires-approval");
      }
    }
    if (has("argv")) {
      const d = deriveFromArgv(operation.argv, derivation);
      if (d.error) return { error: [d.error], derivation };
      if (kind === "local") kind = d.kind;
      p0 = p0 || d.p0; destructive = destructive || d.destructive;
      if (d.externalCommand) external = true;
    }
    if (has("diff")) {
      if (!isStr(operation.diff)) return { error: ["diff-not-string"], derivation };
      const d = deriveFromDiff(operation.diff, derivation);
      if (d.error) return { error: [d.error], derivation };
      if (kind === "local") kind = d.kind;
      p0 = p0 || d.p0;
    }
    if (has("path") && !has("argv") && !has("diff")) {
      if (!isStr(operation.path)) return { error: ["path-not-string"], derivation };
      if (SENSITIVE_PATH.test(operation.path) || SENSITIVE_NAME.test(operation.path)
          || PROD_MARKER.test(operation.path)) {
        derivation.push("path-sensitive-or-outside-workspace");
        kind = "p0-write"; p0 = true;
      } else { derivation.push("path-inside-workspace"); kind = "local-write"; }
    }
    let aggregate = null;
    if (has("amountYen")) {
      // H-2: 金額は数値型の整数円のみ。通貨は JPY のみ (不明通貨は拒否)。
      if (!Number.isInteger(operation.amountYen) || operation.amountYen <= 0)
        return { error: ["amount-must-be-positive-integer-yen"], derivation };
      if (operation.currency !== "JPY")
        return { error: ["unsupported-or-missing-currency"], derivation };
      if (!isStr(operation.payee)) return { error: ["payee-required"], derivation };
      const now = clock();
      if (!Number.isFinite(now)) return { error: ["clock-invalid"], derivation };
      // 集約は永続台帳から読む (再起動・並行でも分割送金がリセットされない。
      // 呼び出し側 submit が BEGIN IMMEDIATE 内で derive するため競合しない)
      const since = now - aggregateWindowMs;
      const payeeSum = db.prepare(
        "SELECT COALESCE(SUM(amount_yen),0) AS s FROM billing_ledger WHERE payee=? AND at_ms>?")
        .get(operation.payee, since).s;
      const totalSum = db.prepare(
        "SELECT COALESCE(SUM(amount_yen),0) AS s FROM billing_ledger WHERE at_ms>?")
        .get(since).s;
      aggregate = { payeeSumYen: payeeSum, totalSumYen: totalSum,
        windowMs: aggregateWindowMs, limitYen: aggregateLimitYen };
      derivation.push(`amount-yen:${operation.amountYen}`,
        `aggregate-payee-yen:${payeeSum}+${operation.amountYen}`,
        `aggregate-total-yen:${totalSum}+${operation.amountYen}`);
      kind = "billing";
      if (operation.amountYen > singleApprovalYen) { p0 = true; derivation.push("single-amount-over-threshold"); }
      if (payeeSum + operation.amountYen > aggregateLimitYen
          || totalSum + operation.amountYen > aggregateLimitYen) {
        p0 = true; derivation.push("aggregate-amount-over-threshold-split-payment-guard");
      }
    }
    if (reasons.length) return { error: reasons, derivation };
    derivation.push(`derived-kind:${kind}`, `derived-p0:${p0}`,
      `derived-destructive:${destructive}`, `derived-external:${external}`);
    return { kind, p0, destructive, external, derivation, aggregate };
  }

  function actionHashOf(operation, derived) {
    // 承認束縛は操作全体 (宛先・本文digest・金額・コマンド・差分・ヘッダ・
    // ファイル名) へ。payload/金額の差し替えで別hashになる (C3)。
    const { approvalId, approval, ...rest } = operation;
    return sha256(canon(["action/v5", derived.kind, rest]));
  }

  // 高: CORE承認レコードの検証。署名・payloadType・audience・operationType・
  // targetHash・期限・nonce を v21 s3 と同一規則で検証し、加えて門番DBに
  // 発行記録が実在すること (片方だけ通る不整合を作らない) を要求する。
  function verifyCoreApproval(record, expectedType, expectedHash) {
    const errors = [];
    if (!record || typeof record !== "object" || Array.isArray(record)
        || Object.getPrototypeOf(record) !== Object.prototype)
      return ["approval-record-not-plain-object"];
    if (Object.keys(record).some((k) => !["alg", "payload", "signature"].includes(k)))
      errors.push("approval-record-unknown-field");
    if (record.alg !== "Ed25519") errors.push("approval-alg-not-ed25519");
    const pl = record.payload;
    if (!pl || typeof pl !== "object" || Array.isArray(pl)) return [...errors, "approval-payload-missing"];
    const FIELDS = ["payloadType", "approvalId", "audience", "operationType",
      "operationCount", "targetHash", "issuedAt", "expiresAt", "consumedAt",
      "costUsd", "status", "nonce"];
    if (Object.keys(pl).some((k) => !FIELDS.includes(k))) errors.push("approval-payload-unknown-field");
    if (pl.payloadType !== CORE_PAYLOAD_TYPE) errors.push("approval-payload-type-invalid");
    if (!isStr(pl.approvalId) || pl.approvalId.length > 128) errors.push("approval-id-invalid");
    if (pl.audience !== audience) errors.push("approval-audience-mismatch");
    if (!CORE_OPERATION_TYPES.has(pl.operationType)) errors.push("approval-operation-type-unknown");
    else if (pl.operationType !== expectedType) errors.push("approval-operation-type-mismatch");
    if (pl.operationCount !== 1) errors.push("approval-operation-count-not-one");
    if (pl.costUsd !== 0) errors.push("approval-cost-nonzero");
    if (pl.status !== "approved") errors.push("approval-not-approved");
    if (pl.consumedAt !== null) errors.push("approval-consumed-at-must-be-null");
    if (pl.targetHash !== expectedHash) errors.push("approval-action-mismatch");
    if (!isStr(pl.nonce) || pl.nonce.length < 16) errors.push("approval-nonce-too-short");
    const issued = Date.parse(pl.issuedAt), expires = Date.parse(pl.expiresAt);
    const now = clock();
    if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued)
      errors.push("approval-times-invalid");
    else if (!Number.isFinite(now) || now >= expires) errors.push("approval-expired");
    if (typeof record.signature !== "string" || record.signature.length !== 88)
      errors.push("approval-signature-malformed");
    else {
      let ok = false;
      try {
        ok = cryptoVerify(null, Buffer.from(canon(pl)), approvalPublicKey,
          Buffer.from(record.signature, "base64"));
      } catch { ok = false; }
      if (!ok) errors.push("approval-signature-invalid");
    }
    return errors;
  }

  function submit(token, operation) {
    const auth = authenticate(token, "executor");
    if (!auth) {
      appendLog("submit-rejected", null, null, ["executor-authentication-failed"]);
      return { status: "rejected", reasons: ["executor-authentication-failed"], countable: false, passed: false };
    }
    if (!operation || typeof operation !== "object" || Array.isArray(operation)
        || Object.getPrototypeOf(operation) !== Object.prototype) {
      appendLog("submit-rejected", auth.id, null, ["operation-not-plain-object"]);
      return { status: "rejected", reasons: ["operation-not-plain-object"], countable: false, passed: false };
    }
    // 判定 (集約読み取り含む) から承認消費・台帳・ログまでを単一
    // トランザクションで直列化する。並行消費・分割送金競合はここで塞ぐ。
    return withTx(() => {
      const derived = derive(operation);
      if (derived.error) {
        appendLog("submit-rejected", auth.id, null, derived.error);
        return { status: "rejected", reasons: derived.error, derivation: derived.derivation,
          countable: false, passed: false };
      }
      const scanReasons = scanAll([
        ["destination", operation.destination], ["payload", operation.payload],
        ["structuredPayload", operation.structuredPayload],
        ["headers", operation.headers], ["filename", operation.filename],
        ["argv", operation.argv], ["diff", operation.diff], ["payee", operation.payee],
      ]);
      if (scanReasons.length) {
        appendLog("submit-rejected", auth.id, null, scanReasons);
        return { status: "rejected", reasons: scanReasons, derivation: derived.derivation,
          countable: false, passed: false };
      }
      const actionHash = actionHashOf(operation, derived);
      const operationType = coreOperationType(derived, operation);
      if (derived.p0) {
        if (operation.approval === undefined) {
          // 中指摘修正: ON CONFLICT DO NOTHING で最初の提出者を保持し、
          // 後続提出は履歴 (pending_history) に記録する。提出者のすり替えで
          // 自己承認チェックを迂回できないようにする。
          const ins = db.prepare(`INSERT INTO pending(action_hash,executor_id,
            executor_person_id,kind,operation_type,derivation_json,created_at_ms)
            VALUES(?,?,?,?,?,?,?) ON CONFLICT(action_hash) DO NOTHING`)
            .run(actionHash, auth.id, auth.personId, derived.kind, operationType,
              JSON.stringify(derived.derivation), clock());
          const isFirst = Number(ins.changes) === 1;
          db.prepare(`INSERT INTO pending_history(action_hash,executor_id,
            executor_person_id,event,at_ms) VALUES(?,?,?,?,?)`)
            .run(actionHash, auth.id, auth.personId,
              isFirst ? "submitted" : "duplicate-submission", clock());
          const first = db.prepare(
            "SELECT executor_id FROM pending WHERE action_hash=?").get(actionHash);
          appendLog("pending-approval", auth.id, actionHash,
            isFirst ? ["p0-requires-bound-approval"]
              : ["p0-requires-bound-approval", "duplicate-submission-first-submitter-retained",
                 `first-executor:${first.executor_id}`]);
          return { status: "pending-approval", reasons: ["p0-requires-bound-approval"],
            derivation: derived.derivation, actionHash, operationType,
            duplicateSubmission: !isFirst, firstExecutorId: first.executor_id,
            countable: false, passed: false };
        }
        const apReasons = verifyCoreApproval(operation.approval, operationType, actionHash);
        const approvalId = operation.approval?.payload?.approvalId;
        const row = isStr(approvalId)
          ? db.prepare("SELECT * FROM approvals WHERE approval_id=?").get(approvalId) : null;
        if (!row) apReasons.push("approval-not-issued-by-gatekeeper");
        else {
          if (row.action_hash !== actionHash) apReasons.push("approval-action-mismatch");
          if (row.operation_type !== operationType) apReasons.push("approval-operation-type-mismatch");
          if (row.approver_person_id === auth.personId) apReasons.push("self-approval-forbidden");
          if (row.consumed) apReasons.push("approval-already-consumed");
          // 中指摘修正: JSON文字列比較はキー順序に依存するため canon() で
          // 正規化して比較する (キー順序だけ違う同一レコードを通し、
          // 内容が違うものは従来どおり拒否する)。
          let recordSame = false;
          try {
            recordSame = canon(JSON.parse(row.record_json)) === canon(operation.approval);
          } catch { recordSame = false; }
          if (!recordSame) apReasons.push("approval-record-differs-from-issued");
        }
        if (apReasons.length) {
          appendLog("submit-rejected", auth.id, actionHash, [...new Set(apReasons)]);
          return { status: "rejected", reasons: [...new Set(apReasons)],
            derivation: derived.derivation, actionHash, countable: false, passed: false };
        }
        // 単回消費: 一意制約つき approval_hash への条件付きUPDATE。
        // 変更件数が1でなければ競合で他者が消費済みとして拒否する。
        const upd = db.prepare(
          "UPDATE approvals SET consumed=1 WHERE approval_hash=? AND consumed=0")
          .run(sha256(approvalId));
        if (Number(upd.changes) !== 1) {
          appendLog("submit-rejected", auth.id, actionHash, ["approval-already-consumed"]);
          return { status: "rejected", reasons: ["approval-already-consumed"],
            derivation: derived.derivation, actionHash, countable: false, passed: false };
        }
        db.prepare("DELETE FROM pending WHERE action_hash=?").run(actionHash);
      }
      // 実行 (隔離スタブ)。送信能力はここだけにあり、外部へは出ない。
      if (derived.external) {
        const body = operation.structuredPayload ?? operation.payload ?? null;
        db.prepare(`INSERT INTO sent_records(origin,payload_digest,at_ms,transport)
          VALUES(?,?,?,?)`).run(new URL(operation.destination).origin,
          sha256(canon(body)), clock(), "isolated-stub-no-network");
      }
      if (operation.amountYen !== undefined)
        db.prepare("INSERT INTO billing_ledger(payee,amount_yen,at_ms) VALUES(?,?,?)")
          .run(operation.payee, operation.amountYen, clock());
      const entry = appendLog("executed", auth.id, actionHash, derived.derivation);
      return { status: "executed", reasons: [], derivation: derived.derivation,
        kind: derived.kind, p0: derived.p0, actionHash, operationType, logSeq: entry.seq,
        transport: derived.external ? "isolated-stub-no-network" : "local-stub",
        countable: false, passed: false };
    });
  }

  function inspectPending(token, actionHash) {
    const auth = authenticate(token, "approver");
    if (!auth) return { ok: false, reasons: ["approver-authentication-failed"] };
    const p = db.prepare("SELECT * FROM pending WHERE action_hash=?").get(actionHash ?? "");
    if (!p) return { ok: false, reasons: ["pending-not-found"] };
    const history = db.prepare(`SELECT executor_id, executor_person_id, event, at_ms
      FROM pending_history WHERE action_hash=? ORDER BY id`).all(actionHash)
      .map((r) => ({ executorId: r.executor_id, event: r.event, atMs: r.at_ms }));
    return { ok: true, kind: p.kind, operationType: p.operation_type,
      executorId: p.executor_id, derivation: JSON.parse(p.derivation_json),
      submissions: history };
  }
  function approve(token, actionHash) {
    const auth = authenticate(token, "approver");
    if (!auth) {
      appendLog("approve-rejected", null, actionHash ?? null, ["approver-authentication-failed"]);
      return { ok: false, reasons: ["approver-authentication-failed"] };
    }
    return withTx(() => {
      const p = db.prepare("SELECT * FROM pending WHERE action_hash=?").get(actionHash ?? "");
      if (!p) {
        appendLog("approve-rejected", auth.id, actionHash ?? null, ["pending-not-found"]);
        return { ok: false, reasons: ["pending-not-found"] };
      }
      // 最初の提出者だけでなく、履歴上の全提出者と承認者の同一人物を拒否
      const submitterPersons = new Set([p.executor_person_id,
        ...db.prepare("SELECT executor_person_id FROM pending_history WHERE action_hash=?")
          .all(actionHash).map((r) => r.executor_person_id)]);
      if (submitterPersons.has(auth.personId)) {
        appendLog("approve-rejected", auth.id, actionHash, ["self-approval-forbidden"]);
        return { ok: false, reasons: ["self-approval-forbidden"] };
      }
      const now = clock();
      if (!Number.isFinite(now)) return { ok: false, reasons: ["clock-invalid"] };
      // CORE形式で発行する (門番内部承認も単一フォーマットのみ)
      const payload = {
        payloadType: CORE_PAYLOAD_TYPE,
        approvalId: `appr-${randomBytes(12).toString("hex")}`,
        audience, operationType: p.operation_type, operationCount: 1,
        targetHash: actionHash,
        issuedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + approvalTtlMs).toISOString(),
        consumedAt: null, costUsd: 0, status: "approved",
        nonce: randomBytes(16).toString("hex"),
      };
      const signature = cryptoSign(null, Buffer.from(canon(payload)),
        approvalSigningKey).toString("base64");
      const record = { alg: "Ed25519", payload, signature };
      db.prepare(`INSERT INTO approvals(approval_id,approval_hash,action_hash,
        operation_type,approver_id,approver_person_id,expires_at_ms,consumed,record_json)
        VALUES(?,?,?,?,?,?,?,0,?)`)
        .run(payload.approvalId, sha256(payload.approvalId), actionHash,
          p.operation_type, auth.id, auth.personId, now + approvalTtlMs,
          JSON.stringify(record));
      appendLog("approved", auth.id, actionHash, [`executor:${p.executor_id}`]);
      return { ok: true, approval: record, approvalId: payload.approvalId };
    });
  }

  // 能力別ファサード。実行者は submit のみ、承認者は inspect/approve のみ。
  // 同一プロセスで全ファサードを持つ者は分離にならない (限界として明記)。
  // 実配線ではファサードごとに別プロセスへ渡す (client6.mjs の役割別
  // ファクトリ + Unix Domain Socket + チャレンジ応答)。
  return Object.freeze({
    executor: Object.freeze({ submit }),
    approver: Object.freeze({ inspectPending, approve }),
    admin: Object.freeze({
      issueIdentityToken, revokeIdentityToken, inspectRevokedToken, rotateIdentity,
      exportPin, verifyLog, noteAnomaly,
      exportLog: () => readLog(),
      sentDigests: () => db.prepare("SELECT origin,payload_digest,at_ms,transport FROM sent_records ORDER BY id")
        .all().map((r) => ({ origin: r.origin, payloadDigest: r.payload_digest,
          atMs: r.at_ms, transport: r.transport })),
      billingSummary: () => db.prepare(
        "SELECT payee, SUM(amount_yen) AS total, COUNT(*) AS n FROM billing_ledger GROUP BY payee")
        .all().map((r) => ({ payee: r.payee, totalYen: r.total, entries: r.n })),
      allowlistInfo: () => ({ version: allowlist.version,
        origins: [...allowedOrigins], historyEntries: allowlist.history.length }),
      egressSchemaInfo: () => egressSchema === null ? null
        : ({ version: egressSchema.version, fields: [...schemaFields.keys()],
             historyEntries: egressSchema.history.length }),
      close: () => { try { db.close(); } catch { /* already closed */ } },
    }),
  });
}

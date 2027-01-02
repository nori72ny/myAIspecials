#!/usr/bin/env node
// check-egress.mjs — 門番外 egress 静的検査 (CI相乗り準備版、2027-01-02)
// 配置先想定: scripts/check-egress.mjs (+ 同フォルダの
// egress-allowlist.json / egress-baseline.json)。ワークフロー変更なしで
// 既存 unit test (tests/egressStaticCheck.test.ts) から --enforce 実行する。
//
// 目的: ORIGIN 本番到達可能ファイル集合の中で、門番 (gateFetch) を
// 経由しない送信口を許可リスト方式で検出し、種別ごとの件数を出す。
// 依存なし (Node 標準のみ)。TypeScript compiler API を使わない理由:
// 隔離環境に node_modules が無くても実測でき、CI 相乗り時も
// `npm ci` 前に走らせられるため。代わりにコメント・文字列・
// テンプレートリテラルのテキスト部を空白化してから走査する
// (行番号は保持。テンプレートの ${...} 式は残す)。
//
// 限界 (正直に明記):
// - 正規表現リテラルは空白化しない。/fetch(/ のような正規表現が
//   あれば誤検出する (現行到達可能集合では未発生を実測で確認する)。
// - env 由来宛先、SDK/依存パッケージ内部の送信は検出できない。
//   変数指定 import()/require()・eval/Function・worker_threads/vm は
//   dynamicCode として数えるが、その先の送信先は証明できない。
//   件数は下限であり全経路の証明ではない。
// - 変数に代入された fetch の別名追跡 (const f = fetchImpl; f()) は
//   しない。禁止するのは「既定で global fetch に落ちる形」と
//   「直接 global fetch を呼ぶ形」である。
//
// 使い方:
//   node check-egress.mjs --root <repo> [--allowlist f] [--baseline f]
//                         [--overlay <dir>] [--json] [--enforce]
//   --overlay: root 相対パスでファイルを差し替えて測る (隔離バッチの
//              件数推移を本番コピーを触らずに実測するため)。
//   --enforce: 許可リスト外件数が baseline と一致しない、または
//              許可リストに理由/承認参照が無い・重複・未知kind・
//              ルート外パス、または陳腐化した許可リスト項目、
//              または baseline に未知kindキーがある場合に exit 1。
//   --allowlist/--baseline 省略時は本スクリプト同フォルダの
//              egress-allowlist.json / egress-baseline.json を使う
//              (無ければ未指定扱い)。--no-defaults で無効化できる
//              (合成フィクスチャの自己テスト用)。
//              baseline 一致を要求する (減少時も更新必須) ことで、
//              バッチPRの差分に「37→34」のような件数推移が残る。

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
// 未知引数・値欠落はFAIL。--enforc のような typo で enforce が
// 無言で外れ、偽の緑になるのを防ぐ (2027-01-02 holdout)。
{
  const valueFlags = new Set(['--root', '--overlay', '--allowlist', '--baseline']);
  const boolFlags = new Set(['--json', '--enforce', '--no-defaults']);
  for (let i = 0; i < args.length; i += 1) {
    if (valueFlags.has(args[i])) {
      if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
        console.error(`check-egress: missing value for ${args[i]}`);
        process.exit(2);
      }
      i += 1;
    } else if (!boolFlags.has(args[i])) {
      console.error(`check-egress: unknown argument: ${args[i]}`);
      process.exit(2);
    }
  }
}
function arg(name, fallback = undefined) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}
const ROOT = resolve(arg('--root', process.cwd()));
const OVERLAY = arg('--overlay') ? resolve(arg('--overlay')) : null;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
function defaultSibling(name) {
  if (args.includes('--no-defaults')) return undefined;
  const p = join(SCRIPT_DIR, name);
  return existsSync(p) ? p : undefined;
}
const ALLOWLIST_PATH = arg('--allowlist') ?? defaultSibling('egress-allowlist.json');
const BASELINE_PATH = arg('--baseline') ?? defaultSibling('egress-baseline.json');
const JSON_OUT = args.includes('--json');
const ENFORCE = args.includes('--enforce');

const ENTRIES = [
  'api/index.ts',
  'server.ts',
  'src/server/createOriginApp.ts',
  'src/mcp/mcpProductionRuntime.ts',
];
const TEST_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const readCache = new Map();
function readRel(rel) {
  if (readCache.has(rel)) return readCache.get(rel);
  const result = readRelUncached(rel);
  readCache.set(rel, result);
  return result;
}
function readRelUncached(rel) {
  // exists/stat で確認してから読む形は TOCTOU (CodeQL high) になるため、
  // 直接読んで「無い・ディレクトリ」だけ null に落とす。
  if (OVERLAY) {
    try {
      return { text: readFileSync(join(OVERLAY, rel), 'utf8'), source: 'overlay' };
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'EISDIR' && error?.code !== 'ENOTDIR') throw error;
    }
  }
  try {
    return { text: readFileSync(join(ROOT, rel), 'utf8'), source: 'root' };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EISDIR' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function resolveSpecifier(fromRel, rawSpec) {
  // tsconfig paths (@/* -> ./*, @origin/domain/* -> packages/domain/src/*)
  // 経由の import も到達可能集合に入れる。エイリアス先の送信口を
  // 「到達不能」として見逃さない (2027-01-02 holdout)。
  const spec = rawSpec.split('?')[0];
  let base;
  if (spec.startsWith('@/')) base = spec.slice(2);
  else if (spec === '@origin/domain') base = 'packages/domain/src/index';
  else if (spec.startsWith('@origin/domain/')) base = `packages/domain/src/${spec.slice('@origin/domain/'.length)}`;
  else if (spec.startsWith('.')) base = join(dirname(fromRel), spec);
  else return null;
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    base.replace(/\.mjs$/, '.mts'),
    base.replace(/\.cjs$/, '.cts'),
    `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`,
    `${base}.jsx`, `${base}.mts`, `${base}.cts`, `${base}.cjs`,
    join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js'),
    join(base, 'index.jsx'), join(base, 'index.mjs'),
  ];
  for (const c of candidates) {
    const rel = relative(ROOT, resolve(ROOT, c)).split('\\').join('/');
    if (rel.startsWith('..')) continue;
    if (readRel(rel)) return rel;
  }
  return null;
}

// コメント・文字列・テンプレートテキスト部を空白化 (改行保持)。
export function stripNonCode(src) {
  const out = src.split('');
  const blank = (i) => { if (out[i] !== '\n') out[i] = ' '; };
  let i = 0;
  const stack = []; // template ${} の深さ管理
  let mode = 'code';
  while (i < src.length) {
    const c = src[i], n = src[i + 1] ?? '';
    if (mode === 'code') {
      if (c === '/' && n === '/') { blank(i); blank(i + 1); i += 2; mode = 'line'; continue; }
      if (c === '/' && n === '*') { blank(i); blank(i + 1); i += 2; mode = 'block'; continue; }
      if (c === "'" || c === '"') { blank(i); i += 1; mode = c; continue; }
      if (c === '`') { blank(i); i += 1; mode = 'template'; continue; }
      if (c === '{' && stack.length) stack[stack.length - 1] += 1;
      if (c === '}' && stack.length) {
        stack[stack.length - 1] -= 1;
        if (stack[stack.length - 1] === 0) { stack.pop(); blank(i); i += 1; mode = 'template'; continue; }
      }
      i += 1; continue;
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; i += 1; continue; }
      blank(i); i += 1; continue;
    }
    if (mode === 'block') {
      if (c === '*' && n === '/') { blank(i); blank(i + 1); i += 2; mode = 'code'; continue; }
      blank(i); i += 1; continue;
    }
    if (mode === "'" || mode === '"') {
      if (c === '\\') { blank(i); blank(i + 1); i += 2; continue; }
      blank(i); i += 1;
      if (c === mode || c === '\n') mode = 'code';
      continue;
    }
    if (mode === 'template') {
      if (c === '\\') { blank(i); blank(i + 1); i += 2; continue; }
      if (c === '$' && n === '{') { blank(i); blank(i + 1); i += 2; stack.push(1); mode = 'code'; continue; }
      blank(i); i += 1;
      if (c === '`') mode = 'code';
      continue;
    }
  }
  return out.join('');
}

const IMPORT_RE = /(import|export)(\s+type)?[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiers(src) {
  const specs = [];
  for (const m of src.matchAll(IMPORT_RE)) {
    const spec = m[3] ?? m[4] ?? m[5] ?? m[6];
    if (spec) specs.push({ spec, typeOnly: Boolean(m[2]) });
  }
  return specs;
}

// 到達可能集合 (非テスト) を BFS で確定する。
function reachable() {
  const seen = new Set();
  const queue = [...ENTRIES];
  const missingEntries = [];
  while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) continue;
    const file = readRel(rel);
    if (!file) { if (ENTRIES.includes(rel)) missingEntries.push(rel); continue; }
    seen.add(rel);
    for (const { spec } of specifiers(file.text)) {
      const target = resolveSpecifier(rel, spec);
      if (target && !seen.has(target)) queue.push(target);
    }
  }
  return { files: [...seen].filter((f) => !TEST_RE.test(f)).sort(), missingEntries };
}

const PATTERNS = [
  // 既定バインディング: = fetch / ?? fetch / || fetch / globalThis.fetch
  // (呼び出し fetch( は directFetch 側。typeof fetch は型位置なので除外)
  ['defaultBinding', /(?:\?\?|\|\||(?<![=!<>+\-*/%&|^])=(?!=|>))\s*(?:(?:globalThis|window|self|global)\s*\.\s*)?fetch\b(?!\s*(?:\?\.)?\s*\()/g],
  // global.fetch / window['fetch'] 等のブラケット形 / 分割代入 /
  // Reflect.get(globalThis, ...) も同じkindで数える (文字列は空白化済み
  // のためブラケット内は見えないが、global系オブジェクトへの
  // ブラケットアクセス自体を送信口候補として数える)。
  ['globalThisFetch', /\b(?:globalThis|window|self|global)\s*\.\s*fetch\b|\b(?:globalThis|window|self|global)\s*\[|\{[^}]*\bfetch\b[^}]*\}\s*=\s*(?:globalThis|window|self|global)\b|\bReflect\s*\.\s*get\s*\(\s*(?:globalThis|window|self|global)\b/g],
  ['directFetch', /(?<![\w$.])fetch\s*(?:\?\.)?\s*(?:\(|\.\s*(?:call|apply|bind)\s*\()/g],
  ['httpsRequest', /\b(?:https|http|requestModule)\s*(?:\.\s*(?:request|get)\s*\(|\[)/g],
  ['netAgent', /new\s+(?:https|http)\s*\.\s*Agent\s*\(/g],
  ['webSocket', /new\s+WebSocket\s*\(/g],
  // ブラウザ送信口 (到達可能集合にクライアントコードが混ざった場合の
  // 門番外送信。XHR/sendBeacon/EventSource/Image/Worker/JSX要素)。
  ['browserEgress', /\bnew\s+(?:XMLHttpRequest|EventSource|Image|Worker|SharedWorker|RTCPeerConnection)\s*\(|\bnavigator\s*\.\s*sendBeacon\s*\(|\bimportScripts\s*\(|<\s*(?:img|iframe|script|link|form|video|audio|source|embed|object)\b[^>]*\b(?:src|href|action|data)\s*=/g],
  // 動的コード実行は送信口を静的に証明できないため候補として数える。
  // 変数指定の import()/require() は RAW_PATTERNS 側で拾う。
  ['dynamicCode', /(?<![\w$.])eval\s*\(|(?<![\w$.])Function\s*\(/g],
  ['pgPool', /new\s+Pool\s*\(/g],
  // 既定送信口フォールバック (右辺が裸の fetch の場合は defaultBinding と
  // 二重計上しないよう除外。それ以外 = defaultOriginSearchFetch 等)
  ['defaultSenderFallback', /\.(?:fetchImpl|internalFetch|guardedFetchFactory)\s*(?:\?\?|\|\|)(?!\s*(?:globalThis\s*\.\s*)?fetch\b(?!\s*\())/g],
];
const IMPORT_KINDS = [
  // http2 (connect) と dns (名前解決=情報送信経路) も送信口候補。
  ['nodeNetImport', /^(?:node:)?(?:https|http|http2|net|tls|dgram|dns(?:\/promises)?)$/],
  ['childProcessImport', /^(?:node:)?child_process$/],
  // worker_threads / vm は任意コード実行経由で送信口を作れる。
  ['dynamicCodeImport', /^(?:node:)?(?:worker_threads|vm)$/],
  ['pgImport', /^pg$/],
  // 既製HTTPクライアントの直接import (門番を迂回する送信口)。
  // サブパス指定 (undici/types 等) も拾う。
  ['httpClientImport', /^(?:undici|axios|got|node-fetch|ky|superagent|request)(?:\/|$)/],
];

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

// 識別子中の unicode escape (f\u0065tch) は正規の fetch と同一。
// 空白化後のコードに残る \uXXXX / \u{XXXX} を英数字へ復号してから
// 走査する (文字列内は空白化済みのため対象は識別子/正規表現のみ)。
function decodeIdentifierEscapes(code) {
  return code.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (whole, braced, plain) => {
    const ch = String.fromCodePoint(parseInt(braced ?? plain, 16));
    return /[A-Za-z0-9_$]/.test(ch) ? ch : whole;
  });
}

// 変数指定の import()/require() は文字列空白化後は静的指定と
// 区別できないため生テキストで拾い、空白化コードの同位置が
// コードであること (コメント/文字列内でないこと) を確認する。
const RAW_PATTERNS = [
  ['dynamicCode', /\bimport\s*\(\s*(?![\s'"`])/g],
  ['dynamicCode', /\brequire\s*\(\s*(?![\s'"`])/g],
];

function scan(files) {
  const findings = [];
  for (const rel of files) {
    const { text } = readRel(rel);
    const stripped = stripNonCode(text);
    const code = decodeIdentifierEscapes(stripped);
    for (const [kind, re] of PATTERNS) {
      for (const m of code.matchAll(re)) {
        // typeof fetch 型注釈は defaultBinding ではない
        if (kind === 'defaultBinding' && /typeof\s*$/.test(code.slice(Math.max(0, m.index - 16), m.index))) continue;
        findings.push({ kind, file: rel, line: lineOf(code, m.index) });
      }
    }
    for (const [kind, re] of RAW_PATTERNS) {
      for (const m of text.matchAll(re)) {
        if (stripped[m.index] === ' ' || stripped[m.index] === undefined) continue;
        findings.push({ kind, file: rel, line: lineOf(text, m.index) });
      }
    }
    for (const { spec, typeOnly } of specifiers(text)) {
      if (typeOnly) continue; // import type は実行時送信口ではない
      for (const [kind, re] of IMPORT_KINDS) {
        if (re.test(spec)) findings.push({ kind, file: rel, line: null, spec });
      }
    }
  }
  return findings;
}

function main() {
  const { files, missingEntries } = reachable();
  const findings = scan(files);

  let allowlist = [];
  if (ALLOWLIST_PATH) {
    allowlist = JSON.parse(readFileSync(resolve(ALLOWLIST_PATH), 'utf8')).entries ?? [];
  }
  const allowKey = (f) => `${f.kind} ${f.file}`;
  const allowSet = new Set(allowlist.map((e) => `${e.kind} ${e.file}`));
  const usedAllow = new Set();
  const unlisted = [];
  for (const f of findings) {
    if (allowSet.has(allowKey(f))) usedAllow.add(allowKey(f));
    else unlisted.push(f);
  }
  const staleAllow = allowlist.filter((e) => !usedAllow.has(`${e.kind} ${e.file}`));
  const knownKinds = new Set([...PATTERNS.map(([k]) => k), ...IMPORT_KINDS.map(([k]) => k)]);
  const seenAllowKeys = new Set();
  const invalidAllow = allowlist.filter((e) => {
    const key = `${e.kind} ${e.file}`;
    const duplicate = seenAllowKeys.has(key);
    seenAllowKeys.add(key);
    return !e.reason || !e.approvalRef || duplicate || !knownKinds.has(e.kind)
      || typeof e.file !== 'string' || e.file.startsWith('/') || e.file.split('/').includes('..');
  });
  const pendingAllow = allowlist.filter((e) => String(e.approvalRef).startsWith('PENDING'));

  const count = (list) => {
    const c = {};
    for (const f of list) c[f.kind] = (c[f.kind] ?? 0) + 1;
    return c;
  };
  const kinds = [...PATTERNS.map(([k]) => k), ...IMPORT_KINDS.map(([k]) => k)];
  const totalCounts = Object.fromEntries(kinds.map((k) => [k, count(findings)[k] ?? 0]));
  const unlistedCounts = Object.fromEntries(kinds.map((k) => [k, count(unlisted)[k] ?? 0]));
  const defaultFiles = new Set(findings.filter((f) => f.kind === 'defaultBinding').map((f) => f.file));

  let baseline = null, baselineDiff = null;
  if (BASELINE_PATH) {
    baseline = JSON.parse(readFileSync(resolve(BASELINE_PATH), 'utf8'));
    baselineDiff = {};
    for (const k of kinds) {
      const expected = baseline.unlisted?.[k] ?? 0;
      if (expected !== unlistedCounts[k]) baselineDiff[k] = { baseline: expected, actual: unlistedCounts[k] };
    }
    if (baseline.reachableFiles !== undefined && baseline.reachableFiles !== files.length) {
      baselineDiff.reachableFiles = { baseline: baseline.reachableFiles, actual: files.length };
    }
    // baseline の未知kindキー (typo) を黙って0扱いしない。
    for (const k of Object.keys(baseline.unlisted ?? {})) {
      if (!kinds.includes(k)) baselineDiff[`unknownKind:${k}`] = { baseline: baseline.unlisted[k], actual: null };
    }
  }

  const report = {
    root: ROOT, overlay: OVERLAY,
    reachableFiles: files.length, missingEntries,
    total: totalCounts, unlisted: unlistedCounts,
    defaultBindingFiles: defaultFiles.size,
    allowlistEntries: allowlist.length,
    pendingAllowlist: pendingAllow.map((e) => `${e.kind} ${e.file}`),
    staleAllowlist: staleAllow.map((e) => `${e.kind} ${e.file}`),
    invalidAllowlist: invalidAllow.map((e) => `${e.kind} ${e.file}`),
    baselineDiff,
    findings: unlisted,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`reachable(non-test): ${files.length} files`);
    if (missingEntries.length) console.log(`MISSING ENTRIES: ${missingEntries.join(', ')}`);
    console.log('kind                 total  unlisted(allowlist外)');
    for (const k of kinds) console.log(`${k.padEnd(22)} ${String(totalCounts[k]).padStart(4)}  ${String(unlistedCounts[k]).padStart(4)}`);
    console.log(`defaultBinding files: ${defaultFiles.size}`);
    console.log(`allowlist: ${allowlist.length} entries (pending approval: ${pendingAllow.length}, stale: ${staleAllow.length}, invalid: ${invalidAllow.length})`);
    if (baselineDiff && Object.keys(baselineDiff).length) {
      console.log('BASELINE DIFF:', JSON.stringify(baselineDiff));
    }
    console.log('--- unlisted findings ---');
    for (const f of unlisted) console.log(`${f.kind} ${f.file}${f.line ? `:${f.line}` : ''}${f.spec ? ` (${f.spec})` : ''}`);
  }

  if (ENFORCE) {
    const problems = [];
    if (missingEntries.length) problems.push(`missing entries: ${missingEntries.join(',')}`);
    if (invalidAllow.length) problems.push(`allowlist without reason/approvalRef: ${invalidAllow.length}`);
    if (staleAllow.length) problems.push(`stale allowlist entries: ${staleAllow.map((e) => `${e.kind} ${e.file}`).join('; ')}`);
    if (baselineDiff && Object.keys(baselineDiff).length) {
      problems.push(`baseline mismatch (update baseline in same PR when counts change): ${JSON.stringify(baselineDiff)}`);
    }
    if (problems.length) {
      console.error(`ENFORCE FAIL:\n- ${problems.join('\n- ')}`);
      process.exit(1);
    }
    (JSON_OUT ? console.error : console.log)('ENFORCE OK (counts match baseline; this is not a pass of single-egress)');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();

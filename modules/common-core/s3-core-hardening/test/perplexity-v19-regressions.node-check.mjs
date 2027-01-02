// v19 external-inspection regressions (Perplexity D-1..D-4).
// D-1/D-2 cases fail on the v19 frozen form (273): DNS labels with
// a leading/trailing hyphen (-foo.example.com, foo-.example.com,
// example.com-), a 64-octet label, and a 254-char FQDN were judged
// public DNS names and allowlistable with a public DNS answer
// (decideEndpointDestination allowed=true), although no such name
// can exist in DNS (RFC 1035 label 1-63 octets, LDH rule; FQDN
// presentation max 253 chars without the trailing dot). D-3 (CI)
// and D-4 (mutation) pin WIRING section 26 residual obligations;
// the Perplexity body was not retrieved in this isolated work
// (browser.open returned no extractable text), so D-3/D-4 detail
// beyond the headings is an inferred mapping of the known
// residuals and must be re-triaged against the body. CI evidence,
// ledger update, wiring and the published-parts inventory remain
// unobtained / not done. Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideEndpointDestination, isCanonicalAuthorityHost, isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};
const label63 = 'a'.repeat(63);
const label64 = 'a'.repeat(64);
// 63+63+63+61 + 3 dots = 253; one more char = 254, labels all <=63.
const fqdn253 = [label63, 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
const fqdn254 = [label63, 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(62)].join('.');

test('D-1: labels with a leading or trailing hyphen are refused', () => {
  for (const host of [
    '-foo.example.com', 'foo-.example.com', '-.example.com',
    'example.-com', 'example.com-', 'a.-b.example.com',
    '--.example.com', 'xn--.example.com', '-foo-.example.com',
    '-foo.example.com.', 'FOO-.EXAMPLE.COM',
  ]) {
    assert.equal(isValidEndpoint(`https://${host}/`), false, host);
    assert.equal(isCanonicalAuthorityHost(host), false, host);
  }
});

test('D-1: decide refuses hyphen-edge labels that were allowed; internal hyphens keep judgement', () => {
  for (const host of ['-foo.example.com', 'foo-.example.com', 'example.com-']) {
    const d = decideEndpointDestination(`https://${host}/`, {
      allowlist: [{ scheme: 'https', host }],
      dnsAnswers: ['8.8.8.8'],
    });
    assert.equal(d.allowed, false, host);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), host);
  }
  // An allowlist entry with a hyphen-edge label is not canonical,
  // so it cannot bless even a same-spelled endpoint.
  for (const u of ['https://foo-bar.example.com/',
    'https://a-b-c.example.com/', 'https://xn--nxasmq6b.example.com/',
    'https://xn--e4bcp.xn--d4b/', 'https://endpoint.example.com/']) {
    assert.equal(isValidEndpoint(u), true, u);
  }
  const ok = decideEndpointDestination('https://foo-bar.example.com/', {
    allowlist: [{ scheme: 'https', host: 'foo-bar.example.com' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(ok.allowed, true);
});

test('D-2: a 64-octet label is refused; a 63-octet label keeps judgement', () => {
  for (const host of [`${label64}.example.com`, `example.${label64}`,
    `a.${label64}.example.com`]) {
    assert.equal(isValidEndpoint(`https://${host}/`), false, host);
    assert.equal(isCanonicalAuthorityHost(host), false, host);
  }
  const d = decideEndpointDestination(`https://${label64}.example.com/`, {
    allowlist: [{ scheme: 'https', host: `${label64}.example.com` }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  assert.equal(isValidEndpoint(`https://${label63}.example.com/`), true);
  assert.equal(isCanonicalAuthorityHost(`${label63}.example.com`), true);
});

test('D-2: a 254-char FQDN is refused; a 253-char FQDN keeps judgement', () => {
  assert.equal(fqdn253.length, 253);
  assert.equal(fqdn254.length, 254);
  for (const host of [fqdn254, `${fqdn254}.`]) {
    assert.equal(isValidEndpoint(`https://${host}/`), false, `len=${host.length}`);
    assert.equal(isCanonicalAuthorityHost(host), false, `len=${host.length}`);
  }
  const d = decideEndpointDestination(`https://${fqdn254}/`, {
    allowlist: [{ scheme: 'https', host: fqdn254 }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  // 253 chars, with or without the root trailing dot, is the
  // largest legal presentation form and keeps previous judgement.
  for (const host of [fqdn253, `${fqdn253}.`]) {
    assert.equal(isValidEndpoint(`https://${host}/`), true, `len=${host.length}`);
    assert.equal(isCanonicalAuthorityHost(host), true, `len=${host.length}`);
  }
  // IP literals are not DNS names and keep previous judgement.
  assert.equal(isValidEndpoint('https://8.8.8.8/'), true);
  assert.equal(isValidEndpoint('https://[2606:4700:4700::1111]/'), true);
});

test('D-3: WIRING section 26 keeps CI evidence unobtained and A2 undecidable', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s26 = wiring.slice(wiring.indexOf('## 26.'));
  assert.ok(s26.length > 0, 'WIRING section 26 exists');
  for (const needle of ['D-1', 'D-2', 'D-3', 'D-4', '63', '253',
    'CI証拠', '未取得', '403', '故意失敗', '未実施',
    'ローカル実走をCI証拠と言わない', 'A2', '判断できない',
    '本文未取得', '再照合', '推定対応', '合格ではない']) {
    assert.ok(s26.includes(needle), `section 26 mentions ${needle}`);
  }
});

test('D-4 (v19): mutation check covers thirty-five mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 37, 'thirty-seven mutants declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 37, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-3: WIRING section 26 keeps wiring unwired and published parts separate', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s26 = wiring.slice(wiring.indexOf('## 26.'));
  for (const needle of ['未配線', '接続固定', 'TLS SNI', '既定OFF',
    '本番公開済み', 'Draft', 'STALE', 'PR本文']) {
    assert.ok(s26.includes(needle), `section 26 mentions ${needle}`);
  }
});

test('D-4: counts agree at 367 / 33 with v19 provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 33);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 367);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('367件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v19 D-1..D-4 +8'), 'runner provenance');
});

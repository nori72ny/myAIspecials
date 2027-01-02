// v16 external-inspection regressions (Perplexity C-1 + D-A..D-E).
// C-1 (major) cases fail on the v16 frozen form (249): backslash
// spellings were valid endpoints and decideEndpointDestination
// returned allowed=true for 'https://example.com\@127.0.0.1/'
// (WHATWG reads '\' as '/', the raw-authority judge read the host
// as 127.0.0.1), and the scheme-separator forms
// 'https:\\0x08080808\' / 'https:/\example.com:0/' /
// 'https:example.com' bypassed the raw-authority checks entirely,
// reviving the v15 hex-literal / port-0 bypasses. Fullwidth-digit
// hosts ('https://８.８.８.８/') were likewise normalised by
// WHATWG+IDNA to 8.8.8.8 and allowlisted as such. D-A..D-E pin
// WIRING §23 residual obligations; the Perplexity body was not
// retrieved in this isolated work, so D-A..D-E are an inferred
// mapping of the known residuals and must be re-triaged against
// the body. CI evidence, base rebase, ledger update, wiring and
// the published-parts inventory remain unobtained / not done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideEndpointDestination, isCanonicalAuthorityHost,
  isNumericHostLiteral, isPublicIpAddress, isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const B = '\\';
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};

test('C-1: backslash spellings are refused as endpoints', () => {
  for (const u of [
    `https://example.com${B}@evil.com/`,
    `https://evil.com${B}@example.com/`,
    `https://example.com${B}@127.0.0.1/`,
    `https://127.0.0.1${B}@example.com/`,
    `https://8.8.8.8${B}@127.0.0.1/`,
    `https://example.com${B}evil.com/`,
    `https://example.com${B}:0/`,
    `https://example.com/path${B}segment`,
    `https:${B}${B}example.com${B}`,
    `https:${B}${B}0x08080808${B}`,
    `https:${B}${B}example.com:0${B}`,
    `https:${B}/example.com:0/`,
    `https:/${B}example.com:0/`,
    'https:/example.com:0/',
    'https:example.com',
    'https://@example.com/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
});

test('C-1: decide refuses backslash bypasses that were allowed', () => {
  const cases = [
    [`https://example.com${B}@127.0.0.1/`,
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
    [`https://example.com${B}@evil.com/`,
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
    [`https:${B}${B}0x08080808${B}`,
      { allowlist: [{ scheme: 'https', host: '8.8.8.8' }] }],
    [`https:${B}${B}example.com${B}`,
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
    ['https://@example.com/',
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
  ];
  for (const [u, opts] of cases) {
    const d = decideEndpointDestination(u, opts);
    assert.equal(d.allowed, false, u);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), u);
  }
  // A backslash / non-canonical allowlist host entry never matches.
  for (const host of [`example.com${B}@evil.com`, 'ｅｘａｍｐｌｅ.com',
    '８.８.８.８', 'example。com', 'exam_ple.com']) {
    const d = decideEndpointDestination('https://example.com/', {
      allowlist: [{ scheme: 'https', host }],
      dnsAnswers: ['8.8.8.8'],
    });
    assert.equal(d.allowed, false, host);
    assert.ok(d.reasons.includes('ENDPOINT_NOT_ALLOWLISTED'), host);
  }
});

test('C-1: fullwidth and IDNA-mapped hosts are refused as written', () => {
  for (const u of [
    'https://８.８.８.８/',
    'https://１２７.０.０.１/',
    'https://１２７．０．０．１/',
    'https://127。0。0。1/',
    'https://8。8。8。8/',
    'https://ｅｘａｍｐｌｅ.com/',
    'https://example。com/',
    'https://example．com/',
    'https://example｡com/',
    'https://example.com。/',
    'https://①②⑦.0.0.1/',
    'https://१२७.०.०.१/',
    'https://example\u00ad.com/',
    'https://exam\u200bple.com/',
    'https://example.com\u200b/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  // The numeric-literal judge recognises the attempt in Unicode
  // digits; the DNS-answer judge keeps refusing it as written.
  for (const h of ['８.８.８.８', '１２７．０．０．１', '127。0。0。1',
    '①②⑦.0.0.1']) {
    assert.equal(isNumericHostLiteral(h), true, h);
    assert.equal(isPublicIpAddress(h), false, h);
    assert.equal(isCanonicalAuthorityHost(h), false, h);
  }
  assert.equal(isCanonicalAuthorityHost('example.com'), true);
  assert.equal(isCanonicalAuthorityHost('8.8.8.8'), true);
  assert.equal(isCanonicalAuthorityHost('0x08080808'), false);
  assert.equal(isCanonicalAuthorityHost('[2606:4700:4700::1111]'), true);
});

test('C-1: decide refuses fullwidth hosts that were allowed', () => {
  const cases = [
    ['https://８.８.８.８/',
      { allowlist: [{ scheme: 'https', host: '8.8.8.8' }] }],
    ['https://ｅｘａｍｐｌｅ.com/',
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
    ['https://example。com/',
      { allowlist: [{ scheme: 'https', host: 'example.com' }],
        dnsAnswers: ['8.8.8.8'] }],
  ];
  for (const [u, opts] of cases) {
    const d = decideEndpointDestination(u, opts);
    assert.equal(d.allowed, false, u);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), u);
  }
  const dns = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['８.８.８.８'],
  });
  assert.equal(dns.allowed, false);
  assert.ok(dns.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
});

test('C-1: canonical spellings keep their previous judgement', () => {
  for (const u of ['https://example.com/', 'HTTPS://EXAMPLE.COM/',
    'https://example.com./', 'https://8.8.8.8/',
    'https://[2606:4700:4700::1111]/', 'https://123.example.com/',
    'https://xn--e4bcp.xn--d4b/', 'https://example.com:8443/',
    'https://example.com/@evil.com/', 'https://example.com/%5c@evil.com/',
    'https://example.com/path?x=1']) {
    assert.equal(isValidEndpoint(u), true, u);
  }
  const ok = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(ok.allowed, true);
});

test('D-E: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-A/D-B/D-C: WIRING §23 keeps CI, base and ledger residuals open', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s23 = wiring.slice(wiring.indexOf('## 23.'));
  assert.ok(s23.length > 0, 'WIRING §23 exists');
  for (const needle of ['D-A', 'D-B', 'D-C', 'CI証拠', '未取得', '403',
    'rebase', 'base赤', '故意失敗', 'STALE', 'PR本文', '合格ではない',
    '本文未取得', '再照合']) {
    assert.ok(s23.includes(needle), `§23 mentions ${needle}`);
  }
});

test('D-D/D-E: WIRING §23 keeps wiring unwired; counts agree at 343 / 30', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s23 = wiring.slice(wiring.indexOf('## 23.'));
  for (const needle of ['D-D', 'D-E', 'C-1', 'バックスラッシュ', '全角',
    '未配線', '接続固定', 'TLS SNI', '既定OFF', '本番公開済み',
    'Draft', 'A2', 'A5', '判断できない']) {
    assert.ok(s23.includes(needle), `§23 mentions ${needle}`);
  }
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v16 C-1/D-A..D-E +8'), 'runner provenance');
});

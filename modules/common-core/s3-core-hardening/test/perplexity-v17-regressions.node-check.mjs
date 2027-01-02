// v17 external-inspection regressions (Perplexity D-1..D-7).
// D-1..D-3 cases fail on the v17 frozen form (257): the deprecated
// IPv4-compatible prefix ::/96 was re-judged by its embedded IPv4
// (::8.8.8.8 judged public and allowlistable), reserved /
// locally-resolved names (localhost.localdomain, *.home.arpa,
// *.onion, ...) were judged public DNS names, and the pre-path
// '?@' spelling (https://example.com?@127.0.0.1/) was allowed
// even though a [^/]* authority reader splits userinfo at the
// last '@' and reads the host as 127.0.0.1. D-4..D-7 pin WIRING
// section 24 residual obligations; the Perplexity body was not
// retrieved in this isolated work, so D-4..D-7 are an inferred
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
  decideEndpointDestination, isPublicIpAddress, isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};

test('D-1: ::/96 IPv4-compatible is refused outright, embedded or not', () => {
  for (const u of [
    'https://[::8.8.8.8]/',
    'https://[::808:808]/',
    'https://[0:0:0:0:0:0:808:808]/',
    'https://[::127.0.0.1]/',
    'https://[::1]/',
    'https://[::]/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  for (const a of ['::8.8.8.8', '::808:808', '0:0:0:0:0:0:808:808',
    '[::8.8.8.8]', '::127.0.0.1', '::1', '::']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
});

test('D-1: decide refuses ::/96 that was allowed; mapped/6to4 keep v12 rule, NAT64 refused at v21', () => {
  const d = decideEndpointDestination('https://[::8.8.8.8]/', {
    allowlist: [{ scheme: 'https', host: '::808:808' }],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  const dns = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['::8.8.8.8'],
  });
  assert.equal(dns.allowed, false);
  assert.ok(dns.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
  // v12/v14 design retained for mapped/6to4: re-judged by the
  // embedded IPv4. NAT64 moved to outright refusal at v21 D-2.
  for (const a of ['::ffff:8.8.8.8', '2002:808:808::']) {
    assert.equal(isPublicIpAddress(a), true, a);
  }
  for (const a of ['::ffff:127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b::8.8.8.8', '2002:a9fe:a9fe::']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
});

test('D-2: reserved / locally-resolved names are refused as endpoints', () => {
  for (const u of [
    'https://localhost.localdomain/',
    'https://foo.localdomain/',
    'https://foo.localhost.localdomain/',
    'https://localhost.localdomain./',
    'https://foo.broadcasthost/',
    'https://foo.home.arpa/',
    'https://home.arpa/',
    'https://1.0.0.127.in-addr.arpa/',
    'https://foo.onion/',
    'https://foo.alt/',
    'https://foo.lan/',
    'https://foo.home/',
    'https://foo.corp/',
    'https://foo.intranet/',
    'https://foo.private/',
    'https://LOCALHOST.LOCALDOMAIN/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
});

test('D-2: decide refuses reserved names that were allowed with public DNS', () => {
  for (const host of ['localhost.localdomain', 'foo.home.arpa', 'foo.onion']) {
    const d = decideEndpointDestination(`https://${host}/`, {
      allowlist: [{ scheme: 'https', host }],
      dnsAnswers: ['8.8.8.8'],
    });
    assert.equal(d.allowed, false, host);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), host);
  }
  // Delegated public names that merely contain a reserved label
  // keep previous judgement. (v18 E-1: the RFC 6761 reserved
  // TLDs .test/.invalid/.example, left format-valid here, are now
  // refused; see perplexity-v18-regressions.)
  for (const u of ['https://localdomain.example.com/',
    'https://broadcasthost.example.com/', 'https://endpoint.example.com/']) {
    assert.equal(isValidEndpoint(u), true, u);
  }
});

test('D-3: pre-path ?@ spellings are refused as endpoints', () => {
  for (const u of [
    'https://example.com?@127.0.0.1/',
    'https://example.com?@evil.com/',
    'https://example.com?x=@evil.com',
    'https://example.com:8443?@evil.com/',
    'https://8.8.8.8?@127.0.0.1/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
});

test('D-3: decide refuses ?@ that was allowed; post-path @ keeps judgement', () => {
  const d = decideEndpointDestination('https://example.com?@127.0.0.1/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  for (const u of ['https://example.com/@evil.com/',
    'https://example.com/?@127.0.0.1', 'https://example.com/path?@evil.com',
    'https://example.com/path?x=@evil.com', 'https://example.com?x=1',
    'https://example.com/', 'https://8.8.8.8/',
    'https://[2606:4700:4700::1111]/']) {
    assert.equal(isValidEndpoint(u), true, u);
  }
  const ok = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(ok.allowed, true);
});

test('D-4: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-5/D-6/D-7: WIRING section 24 keeps residuals open; counts agree at 343 / 30', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s24 = wiring.slice(wiring.indexOf('## 24.'));
  assert.ok(s24.length > 0, 'WIRING section 24 exists');
  for (const needle of ['D-1', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6', 'D-7',
    '::/96', 'localhost.localdomain', '?@', 'CI証拠', '未取得', 'STALE',
    'PR本文', '未配線', '接続固定', 'TLS SNI', '既定OFF', '本番公開済み',
    'Draft', 'A2', 'A5', '判断できない', '合格ではない', '本文未取得',
    '再照合', '推定対応']) {
    assert.ok(s24.includes(needle), `section 24 mentions ${needle}`);
  }
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v17 D-1..D-7 +8'), 'runner provenance');
});

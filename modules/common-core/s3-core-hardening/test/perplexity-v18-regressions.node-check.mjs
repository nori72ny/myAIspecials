// v18 external-inspection regressions (Perplexity E-1..E-8).
// E-1/E-2 cases fail on the v18 frozen form (265): the RFC 6761
// reserved TLDs .test/.invalid/.example were judged public DNS
// names (foo.test allowlistable with a public DNS answer,
// allowed=true), and the deprecated 6bone prefix 3ffe::/16 was
// judged global unicast (endpoint and DNS answer alike). E-3..E-8
// pin WIRING section 25 residual obligations; the Perplexity body
// was not retrieved in this isolated work, so E-3..E-8 are an
// inferred mapping of the known residuals and must be re-triaged
// against the body. CI evidence, base rebase, ledger update,
// wiring and the published-parts inventory remain unobtained /
// not done. Not a pass.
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

test('E-1: RFC 6761 reserved TLDs .test/.invalid/.example are refused', () => {
  for (const u of [
    'https://foo.test/',
    'https://a.b.test/',
    'https://foo.test./',
    'https://FOO.TEST/',
    'https://example.invalid/',
    'https://foo.invalid/',
    'https://foo.example/',
    'https://a.b.example./',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
});

test('E-1: decide refuses reserved TLDs that were allowed; public names keep judgement', () => {
  for (const host of ['foo.test', 'example.invalid', 'foo.example']) {
    const d = decideEndpointDestination(`https://${host}/`, {
      allowlist: [{ scheme: 'https', host }],
      dnsAnswers: ['8.8.8.8'],
    });
    assert.equal(d.allowed, false, host);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), host);
  }
  // Delegated public names that merely contain a reserved label,
  // and the migrated fixture host, keep previous judgement.
  for (const u of ['https://test.example.com/',
    'https://invalid.example.com/', 'https://example.example.com/',
    'https://endpoint.example.com/', 'https://example.com/']) {
    assert.equal(isValidEndpoint(u), true, u);
  }
  const ok = decideEndpointDestination('https://endpoint.example.com/', {
    allowlist: [{ scheme: 'https', host: 'endpoint.example.com' }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(ok.allowed, true);
});

test('E-2: deprecated 6bone 3ffe::/16 is refused as endpoint and DNS answer', () => {
  for (const u of [
    'https://[3ffe::1]/',
    'https://[3ffe:1234::1]/',
    'https://[3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'https://[3FFE::808:808]/',
  ]) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  for (const a of ['3ffe::1', '3ffe:1234::1', '[3ffe::1]']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
});

test('E-2: decide refuses 3ffe::/16 that was allowed; neighbours keep judgement', () => {
  const d = decideEndpointDestination('https://[3ffe::1]/', {
    allowlist: [{ scheme: 'https', host: '3ffe::1' }],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  const dns = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['3ffe::1'],
  });
  assert.equal(dns.allowed, false);
  assert.ok(dns.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
  // Adjacent global unicast and the mapped/6to4 rule are unchanged;
  // NAT64 moved to outright refusal at v21 D-2.
  for (const a of ['3ffd::1', '3fff:1000::1', '2606:4700:4700::1111',
    '::ffff:8.8.8.8', '2002:808:808::']) {
    assert.equal(isPublicIpAddress(a), true, a);
  }
  assert.equal(isValidEndpoint('https://[2606:4700:4700::1111]/'), true);
});

test('E-3: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('E-4/E-5: WIRING section 25 keeps CI/ledger residuals open', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s25 = wiring.slice(wiring.indexOf('## 25.'));
  assert.ok(s25.length > 0, 'WIRING section 25 exists');
  for (const needle of ['E-1', 'E-2', 'E-3', 'E-4', 'E-5', 'E-6',
    'E-7', 'E-8', '.test', '.invalid', '.example', '3ffe::/16',
    'CI証拠', '未取得', 'STALE', 'PR本文', '本文未取得', '再照合',
    '推定対応', '合格ではない']) {
    assert.ok(s25.includes(needle), `section 25 mentions ${needle}`);
  }
});

test('E-6/E-7: WIRING section 25 keeps wiring unwired and published parts separate', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s25 = wiring.slice(wiring.indexOf('## 25.'));
  for (const needle of ['未配線', '接続固定', 'TLS SNI', '既定OFF',
    '本番公開済み', 'Draft', 'A2', 'A5', '判断できない']) {
    assert.ok(s25.includes(needle), `section 25 mentions ${needle}`);
  }
});

test('E-8: counts agree at 343 / 30 with v18 provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v18 E-1..E-8 +8'), 'runner provenance');
});

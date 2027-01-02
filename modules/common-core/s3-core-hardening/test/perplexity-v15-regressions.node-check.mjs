// v15 external-inspection regressions (Perplexity D-1..D-10).
// D-1/D-2/D-4 cases fail on the v15 frozen form (241): hex/integer/
// short IP literals were silently normalised by URL parsing to a
// public host (0x08080808 / 134744072 / 8.8.2056 -> 8.8.8.8) and
// allowlisted as such, port 0 was a valid allowlistable endpoint,
// and IANA special-purpose IPv4 (192.31.196/24, 192.52.193/24,
// 192.175.48/24) was judged public. D-3 pins the removal of stale
// present-tense 234 counts. D-5..D-10 pin WIRING §22 residual
// obligations; CI evidence, base rebase, ledger update, wiring and
// the published-parts inventory remain unobtained / not done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideEndpointDestination, isNumericHostLiteral, isPublicIpAddress,
  isValidEndpoint,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};

test('D-1: hex, integer and short IP literals are refused as endpoints', () => {
  for (const u of ['https://0x08080808/', 'https://0x7f000001/',
    'https://134744072/', 'https://2130706433/', 'https://127.1/',
    'https://8.8.2056/', 'https://0x7f.0.0.1/', 'https://0x08.8.8.8/',
    'https://8.8.8.8./', 'https://0177.0.0.1/']) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  for (const h of ['0x08080808', '134744072', '127.1', '0x7f.0.0.1', '8.8.8.8']) {
    assert.equal(isNumericHostLiteral(h), true, h);
  }
  for (const h of ['example.com', '123.example.com', '0xzz.example.com']) {
    assert.equal(isNumericHostLiteral(h), false, h);
  }
  // Canonical forms and ordinary hostnames keep their judgement.
  assert.equal(isValidEndpoint('https://8.8.8.8/'), true);
  assert.equal(isValidEndpoint('https://example.com/'), true);
  assert.equal(isValidEndpoint('https://123.example.com/'), true);
});

test('D-1: decide, allowlist and DNS answer refuse non-canonical literals', () => {
  for (const u of ['https://0x08080808/', 'https://134744072/', 'https://8.8.2056/']) {
    const d = decideEndpointDestination(u, {
      allowlist: [{ scheme: 'https', host: '8.8.8.8' }],
    });
    assert.equal(d.allowed, false, u);
    assert.ok(d.reasons.includes('ENDPOINT_INVALID'), u);
  }
  const entry = decideEndpointDestination('https://8.8.8.8/', {
    allowlist: [{ scheme: 'https', host: '0x08080808' }],
  });
  assert.equal(entry.allowed, false);
  assert.ok(entry.reasons.includes('ENDPOINT_NOT_ALLOWLISTED'));
  for (const a of ['0x08080808', '134744072', '127.1', '0x7f.0.0.1']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
  const dns = decideEndpointDestination('https://example.com/', {
    allowlist: [{ scheme: 'https', host: 'example.com' }],
    dnsAnswers: ['0x7f000001'],
  });
  assert.equal(dns.allowed, false);
  assert.ok(dns.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
});

test('D-2: port 0 and non-canonical ports are refused everywhere', () => {
  for (const u of ['https://example.com:0/', 'https://8.8.8.8:0/',
    'https://[2606:4700:4700::1111]:0/', 'https://example.com:0443/',
    'https://example.com:/', 'https://example.com:65536/']) {
    assert.equal(isValidEndpoint(u), false, u);
  }
  assert.equal(isValidEndpoint('https://example.com:443/'), true);
  assert.equal(isValidEndpoint('https://example.com:8443/'), true);
  const zero = decideEndpointDestination('https://example.com:0/', {
    allowlist: [{ scheme: 'https', host: 'example.com', port: 0 }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(zero.allowed, false);
  // A port-0 (or non-integer) allowlist entry never matches either.
  for (const port of [0, '443', 443.5, -1, 65536]) {
    const d = decideEndpointDestination('https://example.com/', {
      allowlist: [{ scheme: 'https', host: 'example.com', port }],
      dnsAnswers: ['8.8.8.8'],
    });
    assert.equal(d.allowed, false, String(port));
  }
  const ok = decideEndpointDestination('https://example.com:8443/', {
    allowlist: [{ scheme: 'https', host: 'example.com', port: 8443 }],
    dnsAnswers: ['8.8.8.8'],
  });
  assert.equal(ok.allowed, true);
});

test('D-4: IANA special-purpose IPv4 ranges are not public', () => {
  for (const a of ['192.31.196.1', '192.52.193.1', '192.175.48.1',
    '::ffff:192.31.196.1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
    '192.88.99.1', '240.0.0.1']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
  for (const u of ['https://192.31.196.1/', 'https://192.52.193.1/',
    'https://192.175.48.1/']) {
    assert.equal(isValidEndpoint(u), false, u);
    const d = decideEndpointDestination(u, {
      allowlist: [{ scheme: 'https', host: u.slice(8, -1) }],
    });
    assert.equal(d.allowed, false, u);
  }
  // Neighbours outside the /24s keep their previous judgement.
  assert.equal(isPublicIpAddress('192.31.197.1'), true);
  assert.equal(isPublicIpAddress('192.52.194.1'), true);
  assert.equal(isPublicIpAddress('192.175.49.1'), true);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
});

test('D-3: no stale present-tense 234 count remains in current docs', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  // Historical provenance (v13 = 234) may stay; a current-form claim
  // of 234 may not.
  assert.ok(!wiring.includes('現行形（234件）'), 'stale current-form 234');
  assert.ok(!wiring.includes('234/234を'), 'stale both-forms 234/234');
  assert.ok(!wiring.includes('件数（234件'), 'stale doc-count 234');
  assert.ok(wiring.includes('343件') && readme.includes('343件'), 'current count stated');
});

test('D-9: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-5/D-6/D-7: WIRING §22 keeps CI, base and ledger residuals open', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s22 = wiring.slice(wiring.indexOf('## 22.'));
  assert.ok(s22.length > 0, 'WIRING §22 exists');
  for (const needle of ['D-5', 'D-6', 'D-7', 'CI証拠', '未取得', '403',
    'rebase', 'base赤', '故意失敗', 'STALE', 'PR本文', '合格ではない']) {
    assert.ok(s22.includes(needle), `§22 mentions ${needle}`);
  }
});

test('D-8/D-10: WIRING §22 keeps wiring unwired; counts agree at 343 / 30', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s22 = wiring.slice(wiring.indexOf('## 22.'));
  for (const needle of ['D-8', 'D-10', '未配線', '接続固定', 'TLS SNI',
    '既定OFF', '本番公開済み', 'Draft', 'A2', 'A5', '判断できない']) {
    assert.ok(s22.includes(needle), `§22 mentions ${needle}`);
  }
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v15 D-1..D-10 +8'), 'runner provenance');
});

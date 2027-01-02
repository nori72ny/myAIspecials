// v12 external-inspection regressions (Perplexity D-1/D-2).
// Each case fails on the v12 frozen form (224) except the marked
// controls/boundaries, which pin that public destinations and
// just-outside-prefix addresses are not over-blocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isValidEndpoint, isPublicIpAddress, validateShareRequest,
} from '../../s1-core-contract/src/validator.mjs';
import { decideOps } from '../src/normalize-decide.mjs';

const H = 'a'.repeat(64);
const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');

test('D-1: NAT64/6to4/v4-compatible embedded IPv4 is re-judged', () => {
  const bad = [
    'https://[64:ff9b::a9fe:a9fe]/x', // NAT64 -> 169.254.169.254
    'https://[64:ff9b::7f00:1]/x', // NAT64 -> 127.0.0.1
    'https://[64:ff9b::c0a8:101]/x', // NAT64 -> 192.168.1.1
    'https://[64:ff9b::a00:1]/x', // NAT64 -> 10.0.0.1
    'https://[2002:a9fe:a9fe::]/x', // 6to4 -> 169.254.169.254
    'https://[2002:7f00:1::]/x', // 6to4 -> 127.0.0.1
    'https://[2002:c0a8:101::]/x', // 6to4 -> 192.168.1.1
    'https://[::7f00:1]/x', // v4-compatible 127.0.0.1
    'https://[::a9fe:a9fe]/x', // v4-compatible metadata
    'https://[64:ff9b:1::a9fe:a9fe]/x', // local-use NAT64 /48
    'https://[64:ff9b:1::808:808]/x', // local-use: refused even if embedded public
    'https://[64:ff9b:0:1::808:808]/x', // not the /96 well-known prefix
  ];
  for (const ep of bad) {
    assert.equal(isValidEndpoint(ep), false, ep);
    const v = validateShareRequest({
      dataClass: 'L0', destination: 'external', containsSecretValue: false,
      costUsd: 0, payloadHash: H, endpoint: ep,
    });
    assert.ok(v.errors.includes('ENDPOINT_INVALID'), `${ep} -> ${v.errors}`);
    const d = decideOps([{
      id: 'e', type: 'external-send', destination: 'external', dataClass: 'L0',
      containsSecretValue: false, costUsd: 0, irreversible: true,
      payloadDigest: H, endpoint: ep,
    }], { now: Date.now(), audience: 'ORIGIN' });
    assert.equal(d.decision, 'deny', ep);
    assert.ok(d.reasons.some((r) => r.rule === 'ENDPOINT_INVALID'), ep);
  }
  // Public embedded 6to4/mapped stay allowed (same rule as ::ffff:).
  // NAT64 public-embedded moved to outright refusal at v21 D-2.
  for (const ep of ['https://[2002:808:808::]/x',
    'https://[::ffff:808:808]/x']) {
    assert.equal(isValidEndpoint(ep), true, ep);
  }
});

test('D-1: special/non-global IPv6 ranges refused, boundaries pinned', () => {
  const bad = [
    'https://[100::1]/x', // 100::/64 discard-only
    'https://[100:0:0:0:ffff::1]/x',
    'https://[2001::1]/x', // 2001::/23 Teredo
    'https://[2001:2::1]/x', // benchmarking
    'https://[2001:20::1]/x', // ORCHIDv2
    'https://[2001:1ff:ffff::1]/x', // last address block of /23
    'https://[2001:db8::1]/x', // documentation /32
    'https://[2001:db8:ffff::1]/x',
    'https://[3fff::1]/x', // documentation 3fff::/20
    'https://[4000::1]/x', // outside global unicast 2000::/3
    'https://[5f00::1]/x', // SRv6 SIDs
    'https://[fe80::1%25eth0]/x', // zone id
  ];
  for (const ep of bad) assert.equal(isValidEndpoint(ep), false, ep);
  const good = [
    'https://[2001:200::1]/x', // just outside 2001::/23
    'https://[2001:db9::1]/x', // just outside documentation /32
    'https://[3fff:1000::1]/x', // just outside 3fff::/20
    'https://[2001:4860:4860::8888]/x',
    'https://[2606:4700:4700::1111]/x',
  ];
  for (const ep of good) assert.equal(isValidEndpoint(ep), true, ep);
});

test('D-2: isPublicIpAddress is the DNS re-check single source', () => {
  for (const ip of ['8.8.8.8', '2606:4700:4700::1111', '[2606:4700:4700::1111]',
    '2002:808:808::']) {
    assert.equal(isPublicIpAddress(ip), true, ip);
  }
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '100.64.0.1',
    '::1', 'fe80::1', 'fd00::1', '64:ff9b::a9fe:a9fe', '64:ff9b::808:808', '64:ff9b:1::808:808',
    '2002:a9fe:a9fe::', '100::1', '2001::1', '2001:db8::1', '4000::1',
    'example.com', '', 'not-an-ip', '999.1.1.1', null, undefined, 42]) {
    assert.equal(isPublicIpAddress(ip), false, String(ip));
  }
});

test('D-2..D-6: WIRING §19 states wiring/evidence obligations', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s19 = wiring.slice(wiring.indexOf('## 19.'));
  assert.ok(s19.length > 0, 'WIRING §19 exists');
  for (const needle of ['allowlist', 'isPublicIpAddress', 'rebinding',
    'CI証拠', '台帳期限', 'PR本文', '未照合', '合格ではない']) {
    assert.ok(s19.includes(needle), `§19 mentions ${needle}`);
  }
});

// v21 external-inspection regressions (Perplexity D-1..D-6).
// D-2/D-3/D-4 cases fail on the v21 frozen form (291): NAT64
// 64:ff9b::808:808 was a public endpoint, allowlistable, and a
// public DNS answer; no Node version was pinned anywhere (no
// engines, runner accepted any major); the ledger deadline check
// read expiresAt:null as no-expiry fresh and Date.parse rolled
// nonexistent instants (2026-02-30T..., T24:00:00) onto other
// days. D-1 (CI), D-5 (Preview) and D-6 (wiring) pin WIRING
// section 28 residual obligations. The Perplexity body was not
// retrieved in this isolated work (browser.open returned no
// extractable text), so D-1..D-6 detail beyond the headings is an
// inferred mapping of the known residuals and must be re-triaged
// against the body. CI evidence, Node 22 measurement, ledger
// update, Preview cause and wiring remain unobtained / not done.
// Not a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isValidEndpoint, isPublicIpAddress, decideEndpointDestination,
} from '../../s1-core-contract/src/validator.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, '..', '..');
const repo = join(core, '..', '..');
const run = (script, args = []) => {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [join(repo, 'scripts', script), ...args],
    { encoding: 'utf8', env, cwd: repo, timeout: 120000 });
};
const deadline = (records, now = '2027-01-02T00:00:00Z') => {
  const dir = mkdtempSync(join(tmpdir(), 'v21-ledger-'));
  const p = join(dir, 'ledger.json');
  // D-4 (Perplexity v23): asOf + recordId are required now.
  const withIds = records.map((r, i) => ({ recordId: `fixture-${i}`, ...r }));
  const asOf = /^\d{4}-\d{2}-\d{2}T/.test(now) && !now.includes('-02-30')
    ? now : '2027-01-01T00:00:00Z';
  writeFileSync(p, JSON.stringify({ asOf, records: withIds }));
  return run('check-ledger-deadline.mjs', ['--ledger', p, '--now', now]);
};

test('D-2: NAT64 refused outright even with public embedded IPv4', () => {
  for (const a of ['64:ff9b::808:808', '64:ff9b::8.8.8.8',
    '0064:ff9b:0:0:0:0:808:808', '64:ff9b::a9fe:a9fe',
    '64:ff9b:1::808:808', '64:ff9b:0:1::808:808', '[64:ff9b::808:808]']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
  for (const ep of ['https://[64:ff9b::808:808]/x',
    'https://[64:ff9b::8.8.8.8]/x']) {
    assert.equal(isValidEndpoint(ep), false, ep);
  }
  const d = decideEndpointDestination('https://[64:ff9b::808:808]/x', {
    allowlist: [{ scheme: 'https', host: '64:ff9b::808:808' }],
    dnsAnswers: [],
  });
  assert.equal(d.allowed, false);
  assert.ok(d.reasons.includes('ENDPOINT_INVALID'));
  const dns = decideEndpointDestination('https://api.example.com/x', {
    allowlist: [{ scheme: 'https', host: 'api.example.com' }],
    dnsAnswers: ['64:ff9b::808:808'],
  });
  assert.equal(dns.allowed, false);
  assert.ok(dns.reasons.includes('DNS_ANSWER_NOT_PUBLIC'));
});

test('D-2: mapped/6to4/global controls keep previous judgement', () => {
  for (const a of ['::ffff:8.8.8.8', '2002:808:808::',
    '2606:4700:4700::1111', '2001:4860:4860::8888', '8.8.8.8']) {
    assert.equal(isPublicIpAddress(a), true, a);
  }
  for (const a of ['::ffff:127.0.0.1', '2002:a9fe:a9fe::']) {
    assert.equal(isPublicIpAddress(a), false, a);
  }
  assert.equal(isValidEndpoint('https://[2606:4700:4700::1111]/x'), true);
});

test('D-3: Node majors pinned in engines and runner, current major supported', () => {
  for (const m of ['s1-core-contract', 's2-capability-ledger', 's3-core-hardening']) {
    const pkg = JSON.parse(readFileSync(join(core, m, 'package.json'), 'utf8'));
    assert.equal(pkg.engines?.node, '20.x || 22.x || 24.x', `${m} engines`); // v24: Node 20 measured
  }
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  assert.ok(runner.includes('const SUPPORTED_NODE_MAJORS = [20, 22, 24];'),
    'runner pins supported majors');
  assert.ok(runner.includes('unsupported node major'), 'runner fails closed');
  const major = Number(process.versions.node.split('.')[0]);
  assert.ok([20, 22, 24].includes(major), `current node ${process.version} is a pinned major`);
});

test('D-3: WIRING section 28 keeps Node 22 unmeasured, matrix required', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s28 = wiring.slice(wiring.indexOf('## 28.'));
  assert.ok(s28.length > 0, 'WIRING section 28 exists');
  for (const needle of ['D-3', 'SUPPORTED_NODE_MAJORS', 'engines',
    '22は候補であり実測証拠では', 'マトリクス', '319件',
    '本文未取得', '再照合', '推定対応', '合格ではない']) {
    assert.ok(s28.includes(needle), `section 28 mentions ${needle}`);
  }
});

test('D-4: expiresAt null fails closed, never plain fresh', () => {
  for (const records of [
    [{ measuredAt: '2027-01-01', expiresAt: null }],
    [{ measuredAt: '2027-01-01', expiresAt: null, expiresAtRedacted: true }],
    [{ measuredAt: '2027-01-01', expiresAt: false }],
  ]) {
    const r = deadline(records);
    assert.equal(r.status, 1, JSON.stringify(records));
    assert.match(r.stderr, /\[ledger-deadline\] FAIL:/);
    assert.ok(!r.stdout.includes('state=fresh'), r.stdout);
  }
  const ok = deadline([{ measuredAt: '2027-01-01', expiresAt: '2027-06-01' }]);
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /state=fresh /);
});

test('D-4: rolled-over instants fail closed; leap day and offsets keep judgement', () => {
  for (const records of [
    [{ measuredAt: '2026-02-30T00:00:00Z' }],
    [{ measuredAt: '2027-01-01T24:00:00Z' }],
    [{ measuredAt: '2027-01-01T23:59:60Z' }],
    [{ measuredAt: '2027-01-01T00:00:00+15:00' }],
    [{ measuredAt: '2027-01-01T00:00:00+14:01' }],
    [{ measuredAt: '2027-01-01', expiresAt: '2027-02-30T00:00:00Z' }],
    [{ measuredAt: '2023-02-29T00:00:00Z' }],
  ]) {
    const r = deadline(records);
    assert.equal(r.status, 1, JSON.stringify(records));
    assert.match(r.stderr, /\[ledger-deadline\] FAIL:/);
  }
  const badNow = deadline([{ measuredAt: '2027-01-01' }], '2027-02-30T00:00:00Z');
  assert.equal(badNow.status, 1);
  assert.match(badNow.stderr, /--now unparseable/);
  // Leap day, +09:00 offset and +14:00 boundary are real instants.
  const leap = deadline([{ measuredAt: '2024-02-29T12:00:00+09:00' }],
    '2024-03-01T00:00:00Z');
  assert.equal(leap.status, 0, `${leap.stdout}${leap.stderr}`);
  const edge = deadline([{ measuredAt: '2027-01-01T14:00:00+14:00' }]);
  assert.equal(edge.status, 0, `${edge.stdout}${edge.stderr}`);
});

test('D-2/D-4: mutation check covers thirty-three mutants and all are killed', () => {
  const src = readFileSync(join(repo, 'scripts', 'mutation-check.mjs'), 'utf8');
  assert.equal([...src.matchAll(/\{ name: '/g)].length, 33, 'thirty-three mutants declared');
  for (const needle of ['NAT64 outright-refusal guard removed',
    'ledger deadline null expiry accepted']) {
    assert.ok(src.includes(needle), `mutant declared: ${needle}`);
  }
  if (process.env.COMMON_CORE_MUTATION_NESTED === '1') return;
  const r = run('mutation-check.mjs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal([...r.stdout.matchAll(/\[mutation\] killed:/g)].length, 33, r.stdout);
  assert.ok(!r.stdout.includes('SURVIVED'), r.stdout);
});

test('D-1/D-5: WIRING section 28 keeps CI evidence and Preview cause unobtained', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s28 = wiring.slice(wiring.indexOf('## 28.'));
  for (const needle of ['D-1', 'D-5', 'CI証拠', '未取得', '403',
    '故意失敗', 'ローカル実走をCI証拠と言わない', 'Preview',
    'Failed・Not deployed', '原因未確定', 'ビルドログ',
    'base起因かPR起因か', 'マージ・公開しない', 'A2', '判断できない']) {
    assert.ok(s28.includes(needle), `section 28 mentions ${needle}`);
  }
});

test('D-4/D-6: WIRING section 28 keeps ledger STALE and wiring unwired', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const s28 = wiring.slice(wiring.indexOf('## 28.'));
  for (const needle of ['D-4', 'D-6', 'STALE', '2027-01-05',
    '未配線', '接続固定', 'TLS SNI', '既定OFF', '影モード',
    '公開済みの部分', 'Draft', '配線承認は別途必要', '24件']) {
    assert.ok(s28.includes(needle), `section 28 mentions ${needle}`);
  }
});

test('D-1..D-6: counts agree at 343 / 30 with v21 provenance', () => {
  const wiring = readFileSync(join(core, 'WIRING_REQUIREMENTS.md'), 'utf8');
  const readme = readFileSync(join(core, 'README.md'), 'utf8');
  const runner = readFileSync(join(repo, 'scripts', 'run-common-core-tests.mjs'), 'utf8');
  const mins = [...runner.matchAll(/\['([^']+\.node-check\.mjs)', (\d+)\]/g)];
  assert.equal(mins.length, 30);
  assert.equal(mins.reduce((s, x) => s + Number(x[2]), 0), 343);
  for (const doc of [readme, wiring]) assert.ok(doc.includes('343件'), 'doc states 319');
  assert.ok(runner.includes('Perplexity v21 D-1..D-6 +10'), 'runner provenance');
});

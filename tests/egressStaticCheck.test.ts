// egressStaticCheck.test.ts — 門番外 egress 静的検査の CI 相乗り (準備版)
//
// 配置先想定: tests/egressStaticCheck.test.ts
// 既存 CI (ci.yml build-and-test) の `npm run test` (vitest) に相乗りし、
// ワークフローファイルを変更せずに scripts/check-egress.mjs --enforce を
// ブロッキング実行する。件数が変わる PR は scripts/egress-baseline.json を
// 同 PR で更新し、差分に件数推移 (例: defaultBinding 37→34) を残すこと。
// 増加・減少時の更新忘れ・許可リスト陳腐化はここで落ちる。
//
// 注意: このテストが緑でも「単一 egress 成立」ではない。baseline には
// 未置換の既定バインディング等が残っており、許可リスト28件は全件
// PENDING-APPROVAL のままである (承認は別途)。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = join(REPO_ROOT, 'scripts', 'check-egress.mjs');

function runChecker(args: string[]): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CHECKER, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    return { code: 0, stdout, stderr: '' };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

describe('egress static check (gatekeeper bypass guard)', () => {
  it('matches the committed baseline and allowlist (enforce)', () => {
    // --allowlist/--baseline は省略時 scripts/ 同フォルダの既定値を使う。
    const { code, stdout, stderr } = runChecker(['--root', REPO_ROOT, '--json', '--enforce']);
    expect(code, stderr).toBe(0);
    const report = JSON.parse(stdout) as {
      missingEntries: string[];
      staleAllowlist: string[];
      invalidAllowlist: string[];
      baselineDiff: Record<string, unknown> | null;
    };
    expect(report.missingEntries).toEqual([]);
    expect(report.staleAllowlist).toEqual([]);
    expect(report.invalidAllowlist).toEqual([]);
    expect(report.baselineDiff).toEqual({});
  }, 60_000);

  it('is not always green: a new default binding fails enforce', () => {
    const root = mkdtempSync(join(tmpdir(), 'egress-fixture-'));
    const files: Record<string, string> = {
      'api/index.ts': "import '../src/server/createOriginApp.js';\n",
      'server.ts': "import './src/server/createOriginApp.js';\n",
      'src/server/createOriginApp.ts':
        "import '../mcp/mcpProductionRuntime.js';\nexport const b = (o: { fetchImpl?: typeof fetch }) => o.fetchImpl ?? fetch;\n",
      'src/mcp/mcpProductionRuntime.ts': 'export {};\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(root, dirname(rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    const baseline = join(root, 'baseline.json');
    writeFileSync(baseline, JSON.stringify({ unlisted: { defaultBinding: 0 } }));
    const { code, stderr } = runChecker([
      '--root', root, '--no-defaults', '--baseline', baseline, '--enforce',
    ]);
    expect(code).toBe(1);
    expect(stderr).toContain('baseline mismatch');
  }, 60_000);

  it('detects holdout bypass forms (global/bracket/destructure/browser/dynamic/alias)', () => {
    const root = mkdtempSync(join(tmpdir(), 'egress-holdout-'));
    const files: Record<string, string> = {
      'api/index.ts': "import '../src/server/createOriginApp.js';\n",
      'server.ts': "import './src/server/createOriginApp.js';\n",
      'src/mcp/mcpProductionRuntime.ts': 'export {};\n',
      'src/evil.ts': 'export const go = (u: string) => fetch(u);\n',
      'src/server/createOriginApp.ts': [
        "import '@/src/evil.js';",
        "import dns from 'node:dns/promises';",
        'export const a = (u: string) => global.fetch(u);',
        "export const b = (u: string) => window['fetch'](u);",
        'const { fetch: f } = globalThis;',
        'export const c = (u: string) => f(u);',
        'export const d = (u: string) => fetch?.(u);',
        'export const e = (u: string, data: string) => navigator.sendBeacon(u, data);',
        'export const g = (code: string) => eval(code);',
        'export const h = (m: string) => import(m);',
        'export const i = (host: string) => dns.lookup(host);',
        "export const s = 'fetch(';",
        '// fetch(',
        '',
      ].join('\n'),
    };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(root, dirname(rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    const { code, stdout } = runChecker(['--root', root, '--no-defaults', '--json']);
    expect(code).toBe(0);
    const report = JSON.parse(stdout) as {
      reachableFiles: number;
      total: Record<string, number>;
    };
    // エイリアス先 src/evil.ts が到達可能集合に入る
    expect(report.reachableFiles).toBe(5);
    expect(report.total.directFetch).toBe(2); // evil.ts + fetch?.()
    expect(report.total.globalThisFetch).toBe(3); // global. / window[] / 分割代入
    expect(report.total.browserEgress).toBe(1); // sendBeacon
    expect(report.total.dynamicCode).toBe(2); // eval + import(変数)
    expect(report.total.nodeNetImport).toBe(1); // dns/promises
  }, 60_000);

  it('fails closed on unknown arguments (enforce typo cannot go silently green)', () => {
    const { code, stderr } = runChecker(['--root', REPO_ROOT, '--enforc']);
    expect(code).toBe(2);
    expect(stderr).toContain('unknown argument');
  }, 60_000);
});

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
});

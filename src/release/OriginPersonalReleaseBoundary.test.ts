import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('ORIGIN Personal production entrypoint', () => {
  it('ships PersonalEditionApp as the production wrapper for the shared UI', () => {
    const entrypoint = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    const personalEdition = readFileSync(resolve(process.cwd(), 'src/components/personal/PersonalEditionApp.tsx'), 'utf8');
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

    expect(entrypoint).toContain("import PersonalEditionApp from './components/personal/PersonalEditionApp'");
    // UI/UX再検査 候補2（2026-12-26）: 設定は開くまで描画されないため
    // 遅延読込。静的importへ戻すと初期転送量が増える。
    expect(entrypoint).toContain("lazy(() => import('./components/SettingsModal'))");
    expect(entrypoint).not.toContain("import SettingsModal from './components/SettingsModal'");
    expect(entrypoint).toContain("import { usePersonalSettings } from './hooks/usePersonalSettings'");
    expect(entrypoint).toContain('<PersonalEditionApp');
    expect(entrypoint).not.toContain("from './hooks/useAppState'");

    // バッチ6（仕様A）：履歴ドロワーがシェルのヘッダーへ移設され、
    // HistoryDrawer も同じモジュールから取り込む形になった。
    expect(personalEdition).toContain("import App, { HistoryDrawer } from '../../App';");
    expect(personalEdition).toContain('onOpenSettings={onOpenSettings}');
    expect(personalEdition).toContain('language={settings?.language ?? \'ja\'}');
    expect(personalEdition).toContain('designTheme={settings?.designTheme ?? \'minimal\'}');

    expect(app).toContain('onOpenSettings');
    expect(app).toContain('ArtifactWorkspace');
    expect(app).toContain('artifact-workspace');
  });

  it('uses a Japanese-first, dependency-light document boundary', () => {
    const document = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const styles = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const entrypoint = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    expect(document).toContain('<html lang="ja">');
    expect(document).toContain('<title>ORIGIN Personal</title>');
    expect(document).not.toContain('Ultimate');
    expect(document).toMatch(/img-src 'self' data: blob:/);
    expect(document).not.toMatch(/img-src[^;]*pollinations\.ai/);
    expect(document).not.toMatch(/img-src[^;]*https:\/\/[^ ;]*(?:\*|unsafe)/);
    expect(document).not.toContain('fonts.googleapis.com');
    expect(styles).not.toContain('fonts.googleapis.com');
    expect(styles).toContain('env(safe-area-inset-bottom)');
    for (const source of [document, styles, entrypoint]) { expect(source).not.toMatch(/manus-runtime|manus\.computer|debug-collector/i); expect(source).not.toMatch(/<script[^>]+src=["']https?:\/\//i); }
  });

  it('does not mount the legacy dashboard API or Mission Engine', () => {
    const serverComposition = readFileSync(resolve(process.cwd(), 'src/server/createOriginApp.ts'), 'utf8');
    expect(serverComposition).toContain('createOriginChatRouter');
    expect(serverComposition).toContain('createOriginLegacyProviderBoundaryRouter');
    expect(serverComposition).not.toContain('createLegacyRouter');
    expect(serverComposition).not.toContain('initMissionEngine');
    expect(serverComposition).not.toMatch(/app\.use\(\s*["']\/api\/v1["']/);
    expect(serverComposition).not.toContain('fonts.googleapis.com');
  });
});

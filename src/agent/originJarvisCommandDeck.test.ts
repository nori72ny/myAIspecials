import { describe, expect, it } from 'vitest';
import { deriveJarvisCommandDeck } from './originJarvisCommandDeck';

describe('JARVIS 司令塔要約（Antigravity Mobile原則の不足分）', () => {
  it('承認待ちは判断待ちが最前面で、途中経過として通知しない', () => {
    const d = deriveJarvisCommandDeck({ stopPhase: 'running', awaiting: true, terminalKind: null });
    expect(d.primary).toBe('needs-you');
    expect(d.headline).toContain('判断待ち');
    expect(d.announce).toBe(false);
    expect(d.checklist.map((c) => c.state)).toEqual(['done', 'current', 'pending']);
  });

  it('停止中はブロックとして知らせてよい', () => {
    for (const stopPhase of ['requested', 'unconfirmed', 'halted'] as const) {
      const d = deriveJarvisCommandDeck({ stopPhase, awaiting: true, terminalKind: null });
      expect(d.primary).toBe('blocked');
      expect(d.announce).toBe(true);
      expect(d.checklist[1].state).toBe('blocked');
    }
  });

  it('完了・取消は終わったときとして知らせてよい', () => {
    const ok = deriveJarvisCommandDeck({ stopPhase: 'running', awaiting: false, terminalKind: 'success' });
    expect(ok.primary).toBe('finished');
    expect(ok.announce).toBe(true);
    const ng = deriveJarvisCommandDeck({ stopPhase: 'running', awaiting: false, terminalKind: 'cancelled' });
    expect(ng.headline).toContain('何も実行していません');
  });

  it('待機中は実行中扱いで通知しない', () => {
    const d = deriveJarvisCommandDeck({ stopPhase: 'running', awaiting: false, terminalKind: null });
    expect(d.primary).toBe('running');
    expect(d.announce).toBe(false);
  });

  it('実行場所・通知方針・片手操作を常に明示し、外部実行を約束しない', () => {
    const d = deriveJarvisCommandDeck({ stopPhase: 'running', awaiting: true, terminalKind: null });
    expect(d.executionPlace).toContain('この端末のブラウザ内');
    expect(d.executionPlace).toContain('他のアプリは操作しません');
    expect(d.notificationPolicy).toContain('止まったとき');
    expect(d.notificationPolicy).toContain('終わったとき');
    expect(d.oneHandNote).toContain('片手の親指');
    expect(d.oneHandNote).toContain('声の「はい」は承認になりません');
  });
});

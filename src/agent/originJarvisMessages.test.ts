import { describe, expect, it } from 'vitest';
import {
  JARVIS_GUIDE_EMPTY_MESSAGE, JARVIS_GUIDE_TIMEOUT_MESSAGE,
  jarvisGuideShownMessage, jarvisGuideTooLongMessage, jarvisRefusalMessage,
} from './originJarvisMessages';
import { planJarvisGuide } from './originJarvisGuidePlanner';
import { JARVIS_GUIDE_TIMEOUT_MESSAGE as GUARD_TIMEOUT } from './originJarvisProcessingGuard';

// 文言の単一正本: 拒否・空白・長文・タイムアウトは結論／理由／次の手の
// 3行構造で固定し、プランナー・ガード・パネルが同じ定数を参照する。
describe('JARVIS文言の単一化', () => {
  it('空白依頼は固定文言をそのまま返す', () => {
    const plan = planJarvisGuide('   ', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) expect(plan.message).toBe(JARVIS_GUIDE_EMPTY_MESSAGE);
    expect(JARVIS_GUIDE_EMPTY_MESSAGE.startsWith('結論：依頼が空です。')).toBe(true);
  });

  it('拒否文は結論→理由→次の手の順で固定される', () => {
    const plan = planJarvisGuide('設定を押して', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.message).toBe(jarvisRefusalMessage(
        '「設定」は押せません。',
        '「設定はどこ？」と聞けば場所を示します。示されたボタンをご自身で押してください。',
      ));
      const lines = plan.message.split('\n');
      expect(lines[0]).toContain('結論：');
      expect(lines[1]).toContain('理由：');
      expect(lines[2]).toContain('次の手：');
    }
  });

  it('長文・タイムアウトも同じ3行構造で、ガードは同じ定数を参照する', () => {
    for (const message of [jarvisGuideTooLongMessage(201, 200), JARVIS_GUIDE_TIMEOUT_MESSAGE]) {
      const lines = message.split('\n');
      expect(lines[0]).toContain('結論：');
      expect(lines[1]).toContain('理由：');
      expect(lines[2]).toContain('次の手：');
      expect(message).not.toContain('dry-run');
    }
    expect(GUARD_TIMEOUT).toBe(JARVIS_GUIDE_TIMEOUT_MESSAGE);
  });

  it('枠表示の完了文は自然文で固定される（外部指摘）', () => {
    expect(jarvisGuideShownMessage('設定の場所を示す（押しません）'))
      .toBe('設定の場所を枠で示しました。押していません。ご自身で押してください。');
  });
});

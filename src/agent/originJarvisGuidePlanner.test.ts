import { describe, expect, it } from 'vitest';
import { planJarvisGuide } from './originJarvisGuidePlanner';

describe('JARVISガイド計画（依頼文→実在要素の案内のみ）', () => {
  it.each([
    ['履歴はどこ？', 'history-drawer-toggle'],
    ['サイドバーを教えて', 'sidebar-toggle'],
    ['メニューの場所', 'sidebar-toggle'],
    ['トップに戻るロゴはどこ', 'origin-logo-home'],
    ['マイクはどこ？', 'voice-input-button'],
    ['緊急停止ボタンの場所を教えて', 'origin-jarvis-stop'],
  ])('「%s」は %s の annotate 計画になる（押さない）', (request, targetId) => {
    const plan = planJarvisGuide(request, 'pc');
    expect(plan.ok).toBe(true);
    if (plan.ok === false) return;
    expect(plan.step.op).toBe('annotate');
    expect(plan.step.targetId).toBe(targetId);
    expect(plan.step.annotation).toEqual({ targetId, label: plan.step.label });
    expect(plan.step.label).toContain('押しません');
  });

  it('iPadでも annotate は計画できる', () => {
    const plan = planJarvisGuide('履歴はどこ？', 'ipad');
    expect(plan.ok).toBe(true);
  });

  it('下スクロールは scroll 計画、iPadでは見える形で断る', () => {
    const pc = planJarvisGuide('下にスクロールして', 'pc');
    expect(pc.ok).toBe(true);
    if (pc.ok) expect(pc.step.params).toEqual({ deltaY: 600 });
    const ipad = planJarvisGuide('下にスクロールして', 'ipad');
    expect(ipad.ok).toBe(false);
    if (ipad.ok === false) expect(ipad.kind).toBe('device');
  });

  it.each(['メールを送信して', 'このファイルを削除して', 'これを買って', 'ボタンを押して'])(
    '不可逆・実行系「%s」は計画にせず断る', (request) => {
      const plan = planJarvisGuide(request, 'pc');
      expect(plan.ok).toBe(false);
      if (plan.ok === false) expect(plan.kind).toBe('refused');
    },
  );

  it('知らない対象は捏造せず例を添えて断る', () => {
    const plan = planJarvisGuide('天気予報のボタンはどこ？', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('unknown');
      expect(plan.message).toContain('履歴はどこ？');
    }
  });

  it('複数対象は勝手に選ばず聞き返す', () => {
    const plan = planJarvisGuide('履歴とサイドバーはどこ？', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) expect(plan.kind).toBe('ambiguous');
  });

  it('空依頼は断る', () => {
    expect(planJarvisGuide('  ', 'pc').ok).toBe(false);
    expect(planJarvisGuide(null, 'pc').ok).toBe(false);
  });
});

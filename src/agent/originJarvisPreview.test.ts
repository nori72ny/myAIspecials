import { describe, expect, it } from 'vitest';
import { OriginJarvisPreview, jarvisApprovalWording, resolveJarvisPreview } from './originJarvisPreview';

describe('JARVIS read-only preview gate', () => {
  it('is default OFF and only enabled by ?jarvis=preview', () => {
    expect(resolveJarvisPreview('')).toBe(false);
    expect(resolveJarvisPreview('?jarvis=on')).toBe(false);
    expect(resolveJarvisPreview('?jarvis=preview')).toBe(true);
  });

  it('read-only plan approves by exact screen wording only, executing nothing external', () => {
    const j = new OriginJarvisPreview(() => 1000);
    expect(j.start(['read', 'transform']).ok).toBe(true);
    expect(j.approve('voice', j.wording ?? '').ok).toBe(false);
    const j2 = new OriginJarvisPreview(() => 1000);
    j2.start(['read', 'transform']);
    const res = j2.approve('screen', j2.wording ?? '');
    expect(res).toMatchObject({ ok: true, executed: false });
    expect(j2.terminal?.kind).toBe('success');
    expect(j2.verifyAudit()).toBe(true);
  });

  it('blocked categories fail closed even after approval', () => {
    for (const cat of ['write', 'external', 'irreversible', 'unknown'] as const) {
      const j = new OriginJarvisPreview(() => 1000);
      j.start(['read', cat]);
      expect(j.blockedSteps).toBe(1);
      expect(j.approve('screen', j.wording ?? '')).toMatchObject({ ok: false, reason: 'FAIL_CLOSED_CATEGORY', executed: false });
    }
  });

  it('wording mutation, expiry and reuse are refused', () => {
    let now = 1000;
    const j = new OriginJarvisPreview(() => now);
    j.start(['read']);
    expect(j.approve('screen', `${j.wording}x`).ok).toBe(false);
    const j2 = new OriginJarvisPreview(() => now);
    j2.start(['read']);
    now += 121_000;
    expect(j2.canApprove).toBe(false);
    expect(j2.approve('screen', j2.wording ?? '').ok).toBe(false);
  });

  it('emergency stop invalidates cards; recovery needs allowlisted reason and old card stays dead', () => {
    const j = new OriginJarvisPreview(() => 1000);
    j.start(['read']);
    const old = j.wording ?? '';
    j.emergencyStop();
    expect(j.halted).toBe(true);
    expect(j.approve('screen', old).ok).toBe(false);
    expect(j.recover('適当な理由').ok).toBe(false);
    expect(j.recover('内容を確認しました').ok).toBe(true);
    expect(j.wording).toBeNull();
    expect(j.verifyAudit()).toBe(true);
  });

  it('double approve is refused and terminal is preserved; cardId/expiry exposed', () => {
    const j = new OriginJarvisPreview(() => 1000);
    j.start(['read']);
    expect(j.cardId).toMatch(/^[0-9a-f]{8}$/);
    expect(j.expiresInSec()).toBe(120);
    expect(j.approve('screen', j.wording ?? '').ok).toBe(true);
    expect(j.approve('screen', j.wording ?? '')).toMatchObject({ ok: false, reason: 'ALREADY_TERMINAL', executed: false });
    expect(j.terminal?.kind).toBe('success');
  });

  it('expiry, cancel and generation invalidate cards; audit carries transitions and $0 evidence', () => {
    let now = 1000;
    const j = new OriginJarvisPreview(() => now);
    j.start(['read']); const gen = j.generation; const w = j.wording ?? '';
    now += 121_000;
    expect(j.approve('screen', w, gen)).toMatchObject({ ok: false, reason: 'CARD_EXPIRED', executed: false });
    const j2 = new OriginJarvisPreview(() => 1000);
    j2.start(['read']); const w2 = j2.wording ?? ''; const g2 = j2.generation;
    j2.cancel();
    expect(j2.approve('screen', w2, g2).ok).toBe(false);
    j2.start(['read']);
    expect(j2.approve('screen', j2.wording ?? '', g2)).toMatchObject({ ok: false, executed: false });
    const j3 = new OriginJarvisPreview(() => 5000);
    j3.start(['read']); j3.emergencyStop(); j3.emergencyStop();
    expect(j3.audit.every((e) => e.costUsd === 0 && e.executed === false && e.atMs === 5000)).toBe(true);
    expect(j3.audit.some((e) => e.event === 'emergency_stop' && e.to === 'halted')).toBe(true);
    expect(j3.verifyAudit()).toBe(true);
    expect(j3.costUsd).toBe(0);
  });

  it('approval wording carries safety line and no raw refs', () => {
    const w = jarvisApprovalWording(['read', 'external']);
    expect(w).toContain('個人情報は送りません。費用は0円です。学習には使いません。');
    expect(w).toContain('今は実行しません');
  });
});

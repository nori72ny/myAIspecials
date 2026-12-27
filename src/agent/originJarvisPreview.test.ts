import { describe, expect, it } from 'vitest';
import { OriginJarvisPreview, jarvisApprovalWording, jarvisCardFacts, jarvisDockDisplay, jarvisDockVisible, readJarvisHaltLatch, resolveJarvisPreview, type JarvisStorageLike } from './originJarvisPreview';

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
    expect(j3.audit.some((e) => e.event === 'emergency_stop_confirmed' && e.to === 'halted')).toBe(true);
    expect(j3.audit.some((e) => e.event === 'emergency_stop_requested' && e.to === 'stop_requested')).toBe(true);
    expect(j3.verifyAudit()).toBe(true);
    expect(j3.costUsd).toBe(0);
  });

  it('approval wording carries safety line and no raw refs', () => {
    const w = jarvisApprovalWording(['read', 'external']);
    expect(w).toContain('個人情報は送りません。費用は0円です。学習には使いません。');
    expect(w).toContain('今は実行しません');
  });
});

describe('JARVIS dock P0 fixes (external re-inspection)', () => {
  const mem = (): JarvisStorageLike & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
  };
  const broken = (): JarvisStorageLike => ({
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  });

  it('card facts never contradict the plan (blocked vs read-only)', () => {
    const blocked = jarvisCardFacts(['read', 'external']);
    expect(blocked.title).toContain('実行できません');
    expect(blocked.impact).toContain('実行しません');
    expect(blocked.basis).not.toContain('含みません');
    expect(blocked.approveLabel).toContain('実行せず止める');
    const read = jarvisCardFacts(['read', 'transform']);
    expect(read.title).toContain('読み取りだけ');
    expect(read.approveLabel).not.toContain('始める');
    const w = jarvisApprovalWording(['read', 'external']);
    expect(w).toContain(blocked.title);
    expect(w).not.toContain('この内容で進めますか');
  });

  it('emergency stop persists across reload and flag drop; recovery clears it', () => {
    const storage = mem();
    const j = new OriginJarvisPreview({ now: () => 1000, storage });
    j.start(['read']);
    j.emergencyStop();
    expect(j.stopPhase).toBe('confirmed');
    expect(readJarvisHaltLatch(storage)).toBe('halted');
    expect(jarvisDockVisible('', storage)).toBe(true); // flag dropped: stop stays in force
    // P0: safety state stays, but normal top shows only a small status;
    // the full panel is limited to ?jarvis=preview.
    expect(jarvisDockDisplay('', storage)).toBe('status');
    expect(jarvisDockDisplay('?jarvis=preview', storage)).toBe('full');
    expect(jarvisDockDisplay('?jarvis=preview&jarvisUnified=1', mem())).toBe('full');
    expect(jarvisDockDisplay('', mem())).toBe('hidden');
    expect(jarvisDockVisible('', mem())).toBe(false); // default OFF otherwise
    const reloaded = new OriginJarvisPreview({ now: () => 2000, storage });
    expect(reloaded.halted).toBe(true);
    expect(reloaded.stopPhase).toBe('confirmed');
    expect(reloaded.start(['read']).ok).toBe(false);
    expect(reloaded.recover('内容を確認しました').ok).toBe(true);
    expect(readJarvisHaltLatch(storage)).toBe('clear');
    expect(jarvisDockVisible('', storage)).toBe(false);
    expect(jarvisDockDisplay('', storage)).toBe('hidden');
  });

  it('stop request and confirmation are distinct; unpersistable stop is unconfirmed', () => {
    const storage = mem();
    const j = new OriginJarvisPreview({ now: () => 1000, storage });
    j.start(['read']);
    expect(j.requestEmergencyStop()).toMatchObject({ ok: true, phase: 'requested' });
    expect(j.approve('screen', j.wording ?? '').ok).toBe(false);
    expect(j.recover('内容を確認しました').ok).toBe(false);
    expect(j.confirmEmergencyStop()).toMatchObject({ ok: true, phase: 'confirmed' });

    const j2 = new OriginJarvisPreview({ now: () => 1000, storage: broken() });
    j2.start(['read']);
    j2.requestEmergencyStop();
    expect(j2.confirmEmergencyStop()).toMatchObject({ ok: false, phase: 'unconfirmed' });
    expect(j2.halted).toBe(true);
    expect(j2.safetyVerified).toBe(false);
    expect(j2.safetyPill).toContain('確認できません');
  });

  it('safety pill only asserts safety when verifiable', () => {
    const ok = new OriginJarvisPreview({ now: () => 1000, storage: mem() });
    expect(ok.safetyPill).toContain('送信なし');
    const fault = new OriginJarvisPreview({ now: () => 1000, storage: broken() });
    expect(fault.latchState).toBe('unknown');
    expect(fault.safetyPill).toContain('安全状態を確認できません');
  });

  it('one active card, terminal exactly once, expiry exactly once', () => {
    let now = 1000;
    const j = new OriginJarvisPreview({ now: () => now, storage: mem() });
    j.start(['read']);
    expect(j.start(['read', 'external'])).toMatchObject({ ok: false, reason: 'CARD_ACTIVE' });
    expect(j.blockedSteps).toBe(0);
    j.cancel(); j.cancel();
    expect(j.approve('screen', j.wording ?? '').ok).toBe(false);
    expect(j.terminalTransitions).toBe(1);
    expect(j.terminal?.kind).toBe('cancelled');

    const j2 = new OriginJarvisPreview({ now: () => now, storage: mem() });
    j2.start(['read']);
    now += 121_000;
    expect(j2.expireIfNeeded()).toBe(true);
    expect(j2.expireIfNeeded()).toBe(false);
    expect(j2.terminalTransitions).toBe(1);
    expect(j2.start(['read']).ok).toBe(true); // fresh card after expiry
  });

  it('recovery refuses when the latch cannot be cleared', () => {
    const storage = mem();
    const j = new OriginJarvisPreview({ now: () => 1000, storage });
    j.emergencyStop();
    storage.removeItem = () => { throw new Error('blocked'); };
    expect(j.recover('内容を確認しました')).toMatchObject({ ok: false, reason: 'LATCH_CLEAR_FAILED' });
    expect(j.halted).toBe(true);
  });
});

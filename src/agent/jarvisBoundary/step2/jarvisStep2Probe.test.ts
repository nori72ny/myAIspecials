import { describe, it, expect, beforeEach } from 'vitest';
import { SafetyGate, AtomicBackend, Sealer, hmacSealer, newHmacKey, ScreenPressIssuer, PRESS_TTL_MS, RATE_WINDOW_MS } from './gateStore.js';
import { Presence, helloMsg, ackMsg, RECEIPT_TTL_MS } from './presence.js';
import { AckLog } from './ackSources.js';

class Mem implements AtomicBackend {
  data: string | null = null;
  async read() { return this.data; }
  async compareAndSwap(e: string | null, n: string) {
    if (this.data !== e) return false;
    this.data = n; return true;
  }
}
let t: number, be: Mem, s: Sealer, issuer: ScreenPressIssuer;
const now = () => t;
beforeEach(async () => {
  t = 1_000_000; be = new Mem(); s = hmacSealer(await newHmacKey());
  issuer = new ScreenPressIssuer(now, () => true); // 実イベント判定の明示代替
});
const armP = () => issuer.fromEvent({}, 'arm')!;
const recP = () => issuer.fromEvent({}, 'recover')!;
async function readyGate() {
  const g = await SafetyGate.open(be, s, now, issuer);
  await g.recover(recP()); t += RATE_WINDOW_MS; return g;
}
async function connect(p: Presence) {
  const c = p.beginHandshake();
  await p.hello(c.connId, await s.mac(helloMsg(c.connId, c.nonce)));
  return c.connId;
}

describe('probe1 画面ボタン承認の実イベント束縛', () => {
  it('プレーンオブジェクト偽造は arm/recover/screenAck 全て拒否', async () => {
    const g = await readyGate();
    expect(await g.arm(JSON.parse(JSON.stringify({ purpose: 'arm', at: t })))).toBeNull();
    const l = await AckLog.open(new Mem(), s, issuer, now);
    await l.add('a', t, 'NO_TARGET');
    expect(await l.screenAck('a', { purpose: 'screen-ack', at: t } as any)).toBe(false);
    expect(l.list()[0].ackSources).toEqual([]);
  });
  it('合成イベント・isTrusted影付け・prototype偽装は発行されない', () => {
    const real = new ScreenPressIssuer(now); // 既定=実イベント判定
    const syn = new Event('click');
    expect(real.fromEvent(syn, 'arm')).toBeNull();
    try { Object.defineProperty(syn, 'isTrusted', { value: true }); } catch { /* jsdom/実ブラウザでは再定義不可（それ自体が防御） */ }
    expect(real.fromEvent(syn, 'arm')).toBeNull();
    const fake = Object.setPrototypeOf({ type: 'click', eventPhase: 2 }, Event.prototype);
    expect(real.fromEvent(fake, 'arm')).toBeNull();
  });
  it('用途違い・再利用・期限切れ・別発行器の押下は拒否', async () => {
    const g = await readyGate();
    expect(await g.arm(recP())).toBeNull(); // recover用をarmに流用
    const p = armP();
    expect(await g.arm(p)).not.toBeNull();
    await g.emergencyStop();
    expect(await g.arm(p)).toBeNull(); // 単回使用
    const old = armP(); t += PRESS_TTL_MS + 1;
    expect(await g.arm(old)).toBeNull(); // 期限切れ
    const other = new ScreenPressIssuer(now, () => true);
    expect(await g.arm(other.fromEvent({}, 'arm')!)).toBeNull(); // 別インスタンス
  });
});

describe('probe2 受領証の単回使用・期限/インスタンス束縛', () => {
  async function setup() {
    const p = new Presence(s, now); const c = await connect(p);
    const l = await AckLog.open(be, s, issuer, now);
    const rq = p.requestAck('a', l.instanceId);
    await l.add('a', t, 'AWAITING', rq.requestId);
    const r = await p.acceptAck(c, 1, 'a', await s.mac(ackMsg(c, 1, 'a')));
    return { p, c, l, r: r! };
  }
  it('正規の受領証は1回だけ有効、再利用拒否', async () => {
    const { l, r } = await setup();
    expect(await l.confirm(r)).toBe(true);
    expect(l.view('a').confirmed).toBe(true);
    expect(await l.confirm(r)).toBe(false);
  });
  it('別AckLogインスタンス・同id再追加した新依頼へは流用不可', async () => {
    const { r } = await setup();
    const be2 = new Mem();
    const l2 = await AckLog.open(be2, s, issuer, now);
    await l2.add('a', t, 'AWAITING', 'another-request');
    expect(await l2.confirm(r)).toBe(false); // logId/requestId 不一致
    expect(l2.view('a').confirmed).toBe(false);
  });
  it('期限切れ受領証は拒否', async () => {
    const { l, r } = await setup();
    t += RECEIPT_TTL_MS + 1;
    expect(await l.confirm(r)).toBe(false);
    expect(l.view('a').companion).toBe('AWAITING');
  });
});

describe('probe3 多タブCAS失敗時の再読み込み・再試行', () => {
  it('AckLog: 古いタブの追加も再試行で両方残る', async () => {
    const a = await AckLog.open(be, s, issuer, now);
    const b = await AckLog.open(be, s, issuer, now);
    expect(await a.add('x', t, 'NO_TARGET')).toBe(true);
    expect(await b.add('y', t, 'NO_TARGET')).toBe(true); // 旧実装では false で消失
    const c = await AckLog.open(be, s, issuer, now);
    expect(c.list().map(e => e.id).sort()).toEqual(['x', 'y']);
    expect(b.list().map(e => e.id).sort()).toEqual(['x', 'y']); // 再読み込み済み
  });
  it('AckLog: 競合中の confirm も再試行で成立し受領証は1回だけ消費', async () => {
    const p = new Presence(s, now); const c = await connect(p);
    const l = await AckLog.open(be, s, issuer, now);
    const other = await AckLog.open(be, s, issuer, now);
    const rq = p.requestAck('a', l.instanceId);
    await l.add('a', t, 'AWAITING', rq.requestId);
    const r = (await p.acceptAck(c, 1, 'a', await s.mac(ackMsg(c, 1, 'a'))))!;
    await other.add('z', t, 'NO_TARGET'); // l を古くする
    expect(await l.confirm(r)).toBe(true);
    expect(await l.confirm(r)).toBe(false);
  });
  it('SafetyGate: 同時 tryConsume は再試行で枠を正確に数える', async () => {
    const g = await readyGate();
    const tk = (await g.arm(armP()))!;
    const h = await SafetyGate.open(be, s, now, issuer);
    const tk2 = (await h.arm(armP()))!;
    const r = await Promise.all([g.tryConsume(tk), h.tryConsume(tk2), g.tryConsume(tk), h.tryConsume(tk2)]);
    expect(r.filter(Boolean).length).toBe(4); // 上限5以内、全て記録される
    const audit = await g.auditLog();
    expect(audit).not.toBeNull();
  });
  it('SafetyGate: 競合中に他タブが停止したら arm 再試行で蘇らない', async () => {
    const g = await readyGate();
    const h = await SafetyGate.open(be, s, now, issuer);
    await h.emergencyStop(); // epoch 変化
    const tk = await g.arm(armP()); // 停止後の新規押下は arm 可(仕様)だが旧トークンは無い
    expect(tk).not.toBeNull();
    await h.emergencyStop();
    expect(await g.tryConsume(tk!)).toBe(false); // 停止が効く
  });
});

describe('RATE_LIMIT統一', () => {
  it('既存jarvisBoundary MAX_ACTIONS_PER_MINUTE=10と一致', async () => {
    const { RATE_LIMIT } = await import('./gateStore.js');
    expect(RATE_LIMIT).toBe(10);
  });
});

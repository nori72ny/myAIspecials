import { describe, it, expect, beforeEach } from 'vitest';
import { SafetyGate, AtomicBackend, Sealer, hmacSealer, newHmacKey, seal, RATE_LIMIT, RATE_WINDOW_MS, ScreenPress, ScreenPressIssuer } from './gateStore.js';
import { Presence, helloMsg, beatMsg, ackMsg, HEARTBEAT_TTL_MS, HANDSHAKE_TTL_MS } from './presence.js';
import { AckLog } from './ackSources.js';

class Mem implements AtomicBackend {
  data: string | null = null; failRead = false; failWrite = false;
  async read() { if (this.failRead) throw new Error('read'); return this.data; }
  async compareAndSwap(e: string | null, n: string) {
    if (this.failWrite) throw new Error('write');
    if (this.data !== e) return false;
    this.data = n; return true;
  }
}
// テストでは実イベント判定を明示注入で代替する(既定は実イベントのみ)
const issuer = new ScreenPressIssuer(() => t, () => true);
const press = (): ScreenPress => issuer.fromEvent({}, 'arm')!;
const rpress = (): ScreenPress => issuer.fromEvent({}, 'recover')!;
const spress = (): ScreenPress => issuer.fromEvent({}, 'screen-ack')!;
let t: number, be: Mem, s: Sealer;
const now = () => t;
beforeEach(async () => { t = 1_000_000; be = new Mem(); s = hmacSealer(await newHmacKey()); });
const open = () => SafetyGate.open(be, s, now, issuer);
async function ready() { const g = await open(); await g.recover(rpress()); t += RATE_WINDOW_MS; return g; }
async function armed() { const g = await ready(); return { g, tk: (await g.arm(press()))! }; }

describe('gate', () => {
  it('01 初回は MISSING で arm 不可', async () => { const g = await open(); expect(g.errorCode).toBe('MISSING'); expect(await g.arm(press())).toBeNull(); });
  it('02 復旧後も DISARMED', async () => { expect((await ready()).status).toBe('DISARMED'); });
  it('03 画面ボタン以外は arm 不可', async () => { const g = await ready(); expect(await g.arm({ purpose: 'arm', at: t } as any)).toBeNull(); });
  it('04 合成クリックは拒否', async () => { const g = await ready(); const syn = new Event('click'); expect(new ScreenPressIssuer(now).fromEvent(syn, 'arm')).toBeNull(); });
  it('05 再起動は DISARMED、旧トークン無効', async () => { const { tk } = await armed(); const g = await open(); expect(g.status).toBe('DISARMED'); await g.arm(press()); expect(await g.tryConsume(tk)).toBe(false); });
  it('06 書き込み途中失敗で DISARMED', async () => { const { g, tk } = await armed(); be.failWrite = true; expect(await g.tryConsume(tk)).toBe(false); expect(g.status).toBe('PERSISTENCE_ERROR'); });
  it('07 arm 時の保存失敗', async () => { const g = await ready(); be.failWrite = true; expect(await g.arm(press())).toBeNull(); });
  it('08 読み込み失敗', async () => { be.failRead = true; expect((await open()).errorCode).toBe('IO'); });
  it('09 切り詰め破損', async () => { await ready(); be.data = be.data!.slice(0, 20); expect((await open()).errorCode).toBe('CORRUPT'); });
  it('10 改竄検知', async () => { await ready(); be.data = be.data!.replace('\\"v\\":1', '\\"v\\":2'); expect((await open()).errorCode).toBe('CORRUPT'); });
  it('11 正しいMACでも余分な項目は拒否', async () => { be.data = await seal(s, 'gate', { v: 1, epoch: 1, rate: [], audit: [], name: 'x' }); expect((await open()).errorCode).toBe('CORRUPT'); });
  it('12 保存するのは安全項目のみ', async () => { await armed(); expect(Object.keys(JSON.parse(JSON.parse(be.data!).p)).sort()).toEqual(['audit', 'epoch', 'rate', 'v']); });
  it('13 緊急停止で旧トークン無効', async () => { const { g, tk } = await armed(); expect(await g.emergencyStop()).toBe(true); await g.arm(press()); expect(await g.tryConsume(tk)).toBe(false); });
  it('14 停止は await 前に効く', async () => { const { g } = await armed(); const p = g.emergencyStop(); expect(g.status).toBe('DISARMED'); await p; });
  it('15 arm 中の停止が勝つ', async () => { const g = await ready(); const a = g.arm(press()); const b = g.emergencyStop(); expect(await a).toBeNull(); await b; expect(g.status).toBe('DISARMED'); });
  it('16 実行判定中の停止が勝つ', async () => { const { g, tk } = await armed(); const a = g.tryConsume(tk); const b = g.emergencyStop(); expect(await a).toBe(false); await b; });
  it('17 停止の保存失敗でも停止', async () => { const { g } = await armed(); be.failWrite = true; expect(await g.emergencyStop()).toBe(false); expect(g.status).toBe('PERSISTENCE_ERROR'); });
  it('18 別タブの停止が効く', async () => { const { g, tk } = await armed(); await (await open()).emergencyStop(); expect(await g.tryConsume(tk)).toBe(false); expect(g.status).toBe('DISARMED'); });
  it('19 破損復旧で旧トークン復活なし', async () => { const { g, tk } = await armed(); be.data = 'x'; await g.tryConsume(tk); await g.recover(rpress()); await g.arm(press()); t += RATE_WINDOW_MS; expect(await g.tryConsume(tk)).toBe(false); });
  it('20 IO復旧で旧トークン復活なし・自動再開なし', async () => { const { g, tk } = await armed(); be.failRead = true; await g.tryConsume(tk); be.failRead = false; await g.recover(rpress()); expect(g.status).toBe('DISARMED'); await g.arm(press()); expect(await g.tryConsume(tk)).toBe(false); });
  it('21 復旧は監査に残る', async () => { be.data = 'x'; const g = await open(); await g.recover(rpress()); expect((await g.auditLog())!.map(a => a.code)).toEqual(['RECOVERED_CORRUPT']); });
  it('22 復旧も画面ボタンのみ', async () => { const g = await open(); expect(await g.recover({ purpose: 'recover', at: t } as any)).toBe(false); });
  it('23 復旧の保存失敗はエラー継続', async () => { const g = await open(); be.failWrite = true; expect(await g.recover(rpress())).toBe(false); expect(g.status).toBe('PERSISTENCE_ERROR'); });
  it('24 レート上限と窓の経過', async () => { const { g, tk } = await armed(); for (let i = 0; i < RATE_LIMIT; i++) expect(await g.tryConsume(tk)).toBe(true); expect(await g.tryConsume(tk)).toBe(false); t += RATE_WINDOW_MS; expect(await g.tryConsume(tk)).toBe(true); });
  it('25 再起動・時計逆行でも窓維持', async () => { const { g, tk } = await armed(); for (let i = 0; i < RATE_LIMIT; i++) await g.tryConsume(tk); t -= 10_000; const h = await open(); expect(await h.tryConsume((await h.arm(press()))!)).toBe(false); });
  it('26 破損復旧直後は枠なし', async () => { be.data = 'x'; const g = await open(); await g.recover(rpress()); expect(await g.tryConsume((await g.arm(press()))!)).toBe(false); });
  it('27 同時実行でも上限超過なし', async () => { const { g, tk } = await armed(); const r = await Promise.all(Array.from({ length: 20 }, () => g.tryConsume(tk))); expect(r.filter(Boolean).length).toBeLessThanOrEqual(RATE_LIMIT); });
});

async function connect(p: Presence) { const c = p.beginHandshake(); await p.hello(c.connId, await s.mac(helloMsg(c.connId, c.nonce))); return c.connId; }
const ack = async (p: Presence, c: string, seq: number, id: string) => p.acceptAck(c, seq, id, await s.mac(ackMsg(c, seq, id)));

describe('presence', () => {
  it('28 不明時は未接続・記録のみ', () => { const p = new Presence(s, now); expect(p.state).toBe('DISCONNECTED'); expect(p.requestAck('a', 'log1').state).toBe('NO_TARGET'); });
  it('29 接続時の実ackは1回だけ', async () => { const p = new Presence(s, now); const c = await connect(p); p.requestAck('a', 'log1'); expect(await ack(p, c, 1, 'a')).not.toBeNull(); expect(await ack(p, c, 2, 'a')).toBeNull(); });
  it('30 期限切れ実ack拒否', async () => { const p = new Presence(s, now); const c = await connect(p); p.requestAck('a', 'log1'); t += HEARTBEAT_TTL_MS; expect(await ack(p, c, 1, 'a')).toBeNull(); });
  it('31 切断直後拒否', async () => { const p = new Presence(s, now); const c = await connect(p); p.requestAck('a', 'log1'); p.disconnect(); expect(await ack(p, c, 1, 'a')).toBeNull(); });
  it('32 MAC検証中の切断も拒否', async () => { const p = new Presence(s, now); const c = await connect(p); p.requestAck('a', 'log1'); const m = await s.mac(ackMsg(c, 1, 'a')); const r = p.acceptAck(c, 1, 'a', m); p.disconnect(); expect(await r).toBeNull(); });
  it('33 古い接続のack拒否', async () => { const p = new Presence(s, now); const old = await connect(p); p.requestAck('a', 'log1'); await connect(p); p.requestAck('a', 'log1'); expect(await ack(p, old, 1, 'a')).toBeNull(); });
  it('34 別鍵のなりすまし拒否', async () => { const p = new Presence(s, now); const evil = hmacSealer(await newHmacKey()); const c = p.beginHandshake(); expect(await p.hello(c.connId, await evil.mac(helloMsg(c.connId, c.nonce)))).toBe(false); expect(p.state).toBe('DISCONNECTED'); });
  it('35 期限切れ hello 拒否', async () => { const p = new Presence(s, now); const c = p.beginHandshake(); t += HANDSHAKE_TTL_MS; expect(await p.hello(c.connId, await s.mac(helloMsg(c.connId, c.nonce)))).toBe(false); });
  it('36 heartbeat は延長、再送は拒否', async () => { const p = new Presence(s, now); const c = await connect(p); const m = await s.mac(beatMsg(c, 1)); t += 4000; expect(await p.heartbeat(c, 1, m)).toBe(true); t += 4000; expect(p.state).toBe('CONNECTED'); expect(await p.heartbeat(c, 1, m)).toBe(false); });
  it('37 時計逆行は未接続', async () => { const p = new Presence(s, now); await connect(p); t -= 1; expect(p.state).toBe('DISCONNECTED'); });
});

describe('ackSources', () => {
  const log = () => AckLog.open(be, s, issuer, now);
  async function confirmed() { const p = new Presence(s, now); const c = await connect(p); const l = await log(); const rq = p.requestAck('a', l.instanceId); await l.add('a', t, 'AWAITING', rq.requestId); await l.confirm((await ack(p, c, 1, 'a'))!); return l; }
  it('38 確認済みは再読み込み後も同じ', async () => { const a = await confirmed(); expect((await log()).view('a')).toEqual(a.view('a')); });
  it('39 確認待ちは再読み込みで不明', async () => { await (await log()).add('a', t, 'AWAITING', 'req-1'); expect((await log()).view('a').companion).toBe('UNKNOWN'); });
  it('40 偽の受領証は拒否', async () => { const l = await log(); await l.add('a', t, 'AWAITING', 'req-1'); expect(await l.confirm({ ackId: 'a', at: t } as any)).toBe(false); });
  it('41 未接続記録は確認済みにならない', async () => { const l = await log(); await l.add('a', t, 'NO_TARGET'); await l.screenAck('a', spress()); expect(l.view('a')).toMatchObject({ companion: 'NO_TARGET', confirmed: false }); });
  it('42 旧記録は不明', async () => { be.data = JSON.stringify([{ id: 'a', at: 1, done: true }]); const l = await log(); expect(l.health).toBe('LEGACY'); expect(l.view('a').confirmed).toBe(false); });
  it('43 破損は完了主張なし・上書きなし', async () => { await confirmed(); be.data = be.data!.replace('CONFIRMED', 'CONFIRMEX'); const bad = be.data; const l = await log(); expect(l.view('a').confirmed).toBe(false); expect(await l.add('b', t, 'NO_TARGET')).toBe(false); expect(be.data).toBe(bad); });
  it('44 保存失敗は表示に反映しない', async () => { const l = await log(); be.failWrite = true; expect(await l.add('a', t, 'NO_TARGET')).toBe(false); expect(l.list()).toEqual([]); });
  it('45 切断後は確認待ちを残さない(保存失敗でも)', async () => { const l = await log(); await l.add('a', t, 'AWAITING', 'req-1'); be.failWrite = true; expect(await l.connectionLost()).toBe(false); expect(l.view('a').companion).toBe('UNKNOWN'); });
});

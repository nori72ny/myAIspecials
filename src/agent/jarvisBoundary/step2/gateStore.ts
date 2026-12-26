export interface AtomicBackend {
  read(): Promise<string | null>;
  /** 現在値が expected の時だけ next に一括置換。部分書き込みを残さないこと。失敗は throw。
   *  Android実装: 単一ロック内で比較し AtomicFile か SharedPreferences.commit() (false は throw) */
  compareAndSwap(expected: string | null, next: string): Promise<boolean>;
}
export interface Sealer { mac(message: string): Promise<string>; verify(message: string, mac: string): Promise<boolean>; }
export type PressPurpose = 'arm' | 'recover' | 'screen-ack' | 'intake-confirm';
export interface ScreenPress { readonly purpose: PressPurpose; readonly at: number }
export const PRESS_TTL_MS = 5_000;

/** 実イベント判定。own property で isTrusted を影にしても prototype getter で読むため通らない。
 *  合成イベント・prototype 偽装・dispatch 終了後の流用も拒否する。 */
export function isTrustedClick(e: unknown): boolean {
  try {
    if (typeof Event === 'undefined' || !(e instanceof Event)) return false;
    const get = Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted')?.get;
    return !!get && get.call(e) === true && e.type === 'click' && e.eventPhase !== 0;
  } catch { return false; }
}

/** 画面ボタン承認の発行器。発行した押下だけが有効で、用途束縛・単回使用・期限付き。
 *  verifyEvent の差し替えは composition root / テストの明示注入のみ(既定は実イベント判定)。 */
export class ScreenPressIssuer {
  private issued = new WeakMap<object, { purpose: PressPurpose; expiresAt: number; used: boolean }>();
  constructor(private now: () => number = Date.now,
              private verifyEvent: (e: unknown) => boolean = isTrustedClick) {}
  fromEvent(event: unknown, purpose: PressPurpose): ScreenPress | null {
    if (!this.verifyEvent(event)) return null;
    const press: ScreenPress = Object.freeze({ purpose, at: this.now() });
    this.issued.set(press, { purpose, expiresAt: this.now() + PRESS_TTL_MS, used: false });
    return press;
  }
  consume(press: unknown, purpose: PressPurpose): boolean {
    if (typeof press !== 'object' || press === null) return false;
    const m = this.issued.get(press);
    if (!m || m.used || m.purpose !== purpose || this.now() > m.expiresAt) return false;
    m.used = true;
    return true;
  }
}
export type ErrorCode = 'MISSING' | 'CORRUPT' | 'IO';
export type AuditCode = 'RECOVERED_MISSING' | 'RECOVERED_CORRUPT' | 'RECOVERED_IO' | 'ARMED' | 'STOPPED';
export interface SafetyRecord { v: 1; epoch: number; rate: number[]; audit: { at: number; code: AuditCode }[] }
export interface Token { readonly epoch: number; readonly bootId: string }

// 既存 jarvisBoundary の MAX_ACTIONS_PER_MINUTE=10 と統一（1分上限10回）
export const RATE_LIMIT = 10;
export const RATE_WINDOW_MS = 60_000;
const AUDIT_CAP = 50;
const AUDIT_CODES: readonly string[] = ['RECOVERED_MISSING', 'RECOVERED_CORRUPT', 'RECOVERED_IO', 'ARMED', 'STOPPED'];

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');

export function hmacSealer(key: CryptoKey): Sealer {
  const mac = async (m: string) => hex(await crypto.subtle.sign('HMAC', key, enc.encode(m)));
  const verify = async (m: string, v: string) => /^[0-9a-f]{64}$/.test(v) && crypto.subtle.verify(
    'HMAC', key, Uint8Array.from(v.match(/../g)!, h => parseInt(h, 16)), enc.encode(m));
  return { mac, verify };
}
export const newHmacKey = () =>
  crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) as Promise<CryptoKey>;

export async function seal(s: Sealer, domain: string, value: unknown): Promise<string> {
  const p = JSON.stringify(value);
  return JSON.stringify({ p, mac: await s.mac(`${domain}|${p}`) });
}
export async function unseal(s: Sealer, domain: string, raw: string): Promise<unknown> {
  const o = JSON.parse(raw);
  if (typeof o?.p !== 'string' || typeof o?.mac !== 'string') throw new Error('shape');
  if (!(await s.verify(`${domain}|${o.p}`, o.mac))) throw new Error('mac');
  return JSON.parse(o.p);
}
const keysAre = (o: object, k: string) => Object.keys(o).sort().join() === k;
const isCount = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
function isRecord(r: any): r is SafetyRecord {
  return !!r && typeof r === 'object' && keysAre(r, 'audit,epoch,rate,v') && r.v === 1 && isCount(r.epoch)
    && Array.isArray(r.rate) && r.rate.length <= RATE_LIMIT && r.rate.every(isCount)
    && Array.isArray(r.audit) && r.audit.length <= AUDIT_CAP
    && r.audit.every((a: any) => !!a && keysAre(a, 'at,code') && isCount(a.at) && AUDIT_CODES.includes(a.code));
}
class StoreError extends Error { constructor(readonly code: ErrorCode) { super(code); } }

export class SafetyGate {
  private armed = false;
  private stopGen = 0;
  private error: ErrorCode | null = null;
  private lastEpoch = 0;
  private readonly bootId = crypto.randomUUID();
  private constructor(private be: AtomicBackend, private sealer: Sealer, private now: () => number,
                      readonly pressIssuer: ScreenPressIssuer) {}

  /** 起動直後は常に DISARMED。データが無い/壊れている場合はエラー状態。 */
  static async open(be: AtomicBackend, sealer: Sealer, now: () => number = Date.now,
                    pressIssuer: ScreenPressIssuer = new ScreenPressIssuer(now)) {
    const g = new SafetyGate(be, sealer, now, pressIssuer);
    try { await g.load(); } catch (e) { g.fail(e); }
    return g;
  }
  get status(): 'DISARMED' | 'ARMED' | 'PERSISTENCE_ERROR' {
    return this.error ? 'PERSISTENCE_ERROR' : this.armed ? 'ARMED' : 'DISARMED';
  }
  get errorCode() { return this.error; }

  private fail(e: unknown) { this.armed = false; this.error = e instanceof StoreError ? e.code : 'IO'; }

  private async load(): Promise<{ raw: string; rec: SafetyRecord }> {
    const raw = await this.be.read().catch(() => { throw new StoreError('IO'); });
    if (raw === null) throw new StoreError('MISSING');
    const rec = await unseal(this.sealer, 'gate', raw).catch(() => { throw new StoreError('CORRUPT'); });
    if (!isRecord(rec)) throw new StoreError('CORRUPT');
    this.lastEpoch = Math.max(this.lastEpoch, rec.epoch);
    return { raw, rec };
  }
  private async save(expected: string | null, rec: SafetyRecord): Promise<boolean> {
    const ok = await this.be.compareAndSwap(expected, await seal(this.sealer, 'gate', rec));
    if (ok) this.lastEpoch = Math.max(this.lastEpoch, rec.epoch);
    return ok;
  }
  private log(rec: SafetyRecord, code: AuditCode): SafetyRecord {
    return { ...rec, audit: [...rec.audit, { at: this.now(), code }].slice(-AUDIT_CAP) };
  }

  async arm(press: ScreenPress): Promise<Token | null> {
    if (!this.pressIssuer.consume(press, 'arm') || this.error) return null;
    const gen = this.stopGen;
    try {
      let epoch: number | null = null;
      for (let i = 0; i < 5; i++) { // 多タブ CAS 競合は再読み込みして再試行
        const { raw, rec } = await this.load();
        if (epoch === null) epoch = rec.epoch;
        // 競合中に停止/復旧(epoch変化)が起きたら再試行で蘇らせない
        if (gen !== this.stopGen || rec.epoch !== epoch) return null;
        if (await this.save(raw, this.log(rec, 'ARMED'))) {
          if (gen !== this.stopGen || this.error) return null;
          this.armed = true;
          return Object.freeze({ epoch: rec.epoch, bootId: this.bootId });
        }
      }
      return null;
    } catch (e) { this.fail(e); return null; }
  }

  /** 実行直前に毎回呼ぶ。枠の記録を保存できた時だけ true。 */
  async tryConsume(token: Token): Promise<boolean> {
    const gen = this.stopGen;
    const valid = () => this.armed && !this.error && gen === this.stopGen && token?.bootId === this.bootId;
    if (!valid()) return false;
    try {
      for (let i = 0; i < 5; i++) { // CAS 競合時は再読み込みし、枠を数え直して再試行
        const { raw, rec } = await this.load();
        if (rec.epoch !== token.epoch) { this.armed = false; return false; }
        const t = this.now();
        const rate = rec.rate.filter(x => x > t - RATE_WINDOW_MS); // 時計が戻っても未来の記録は数える
        if (rate.length >= RATE_LIMIT || !valid()) return false;
        if (await this.save(raw, { ...rec, rate: [...rate, t] })) return valid();
      }
      return false;
    } catch (e) { this.fail(e); return false; }
  }

  /** 認証不要(誰の声でも可)。最初の await より前に停止する。戻り値は停止を永続化できたか。 */
  async emergencyStop(): Promise<boolean> {
    this.armed = false;
    this.stopGen++;
    try {
      for (let i = 0; i < 5; i++) {
        const { raw, rec } = await this.load();
        if (await this.save(raw, this.log({ ...rec, epoch: rec.epoch + 1 }, 'STOPPED'))) return true;
      }
      throw new StoreError('IO');
    } catch (e) { this.fail(e); return false; }
  }

  /** 画面ボタンのみ。成功しても DISARMED のまま(再開には arm が別に必要)。 */
  async recover(press: ScreenPress): Promise<boolean> {
    if (!this.pressIssuer.consume(press, 'recover') || !this.error) return false;
    try {
      for (let i = 0; i < 5; i++) { // CAS 競合時は最新状態で判定し直す
        const raw = await this.be.read();
        let old: SafetyRecord | null = null;
        if (raw !== null) {
          try { const r = await unseal(this.sealer, 'gate', raw); if (isRecord(r)) old = r; } catch { /* 破損扱い */ }
        }
        if (old && old.epoch > this.lastEpoch) { // 他タブが既に復旧/停止済みなら上書きせずエラーだけ解く
          this.armed = false; this.error = null;
          this.lastEpoch = old.epoch;
          return true;
        }
        const t = this.now();
        const code: AuditCode = old ? 'RECOVERED_IO' : raw === null ? 'RECOVERED_MISSING' : 'RECOVERED_CORRUPT';
        const rec: SafetyRecord = {
          v: 1,
          // epoch を必ず進め、エラー前の旧トークンを復活させない
          epoch: Math.max(this.lastEpoch, old?.epoch ?? 0, t) + 1,
          // 使用数が分からない時は枠を使い切った扱いにする
          rate: old ? old.rate : Array<number>(RATE_LIMIT).fill(t),
          audit: old?.audit ?? [],
        };
        this.armed = false;
        if (await this.save(raw, this.log(rec, code))) { this.error = null; return true; }
      }
      return false;
    } catch { return false; }
  }

  async auditLog() { try { return (await this.load()).rec.audit; } catch { return null; } }
}

/* ---- 動く試作: IndexedDB (ブラウザ / Android WebView) ---- */
const req = <T>(r: IDBRequest<T>) => new Promise<T>((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
const done = (tx: IDBTransaction) => new Promise<void>((ok, ng) => { tx.oncomplete = () => ok(); tx.onabort = () => ng(tx.error ?? new Error('abort')); });

export async function openIdb(name = 'jarvis-safety') {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  const db = await req(open);
  const backend = (slot: string): AtomicBackend => ({
    async read() {
      return (await req(db.transaction('kv').objectStore('kv').get(slot))) ?? null;
    },
    async compareAndSwap(expected, next) {
      const tx = db.transaction('kv', 'readwrite', { durability: 'strict' });
      const end = done(tx);
      const st = tx.objectStore('kv');
      let swapped = false;
      const g = st.get(slot);
      g.onsuccess = () => { if ((g.result ?? null) === expected) { st.put(next, slot); swapped = true; } };
      await end;
      return swapped;
    },
  });
  /** 抽出不可の端末鍵。同時初回起動でも1本に揃える。 */
  async function deviceKey(): Promise<CryptoKey> {
    const get = () => req(db.transaction('kv').objectStore('kv').get('key')) as Promise<CryptoKey | undefined>;
    const found = await get();
    if (found) return found;
    const key = await newHmacKey();
    const tx = db.transaction('kv', 'readwrite');
    const end = done(tx);
    tx.objectStore('kv').add(key, 'key');
    await end.catch(() => {});
    const stored = await get();
    if (!stored) throw new Error('key not persisted');
    return stored;
  }
  return { backend, deviceKey, close: () => db.close() };
}
